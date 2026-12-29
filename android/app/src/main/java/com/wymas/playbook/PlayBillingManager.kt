package com.wymas.playbook

import android.app.Activity
import android.content.Context
import android.util.Log
import com.android.billingclient.api.AcknowledgePurchaseParams
import com.android.billingclient.api.BillingClient
import com.android.billingclient.api.BillingClientStateListener
import com.android.billingclient.api.BillingFlowParams
import com.android.billingclient.api.BillingResult
import com.android.billingclient.api.PendingPurchasesParams
import com.android.billingclient.api.ProductDetails
import com.android.billingclient.api.Purchase
import com.android.billingclient.api.PurchasesUpdatedListener
import com.android.billingclient.api.QueryProductDetailsParams
import com.android.billingclient.api.QueryPurchasesParams
import com.android.billingclient.api.acknowledgePurchase
import com.android.billingclient.api.QueryProductDetailsResult
import com.android.billingclient.api.ProductDetailsResponseListener
import com.android.billingclient.api.queryPurchasesAsync
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import org.json.JSONArray
import org.json.JSONObject
import kotlin.coroutines.resume

/**
 * Google Play Billing Library 8 integration for PlaySave subscriptions.
 *
 * Mirrors iOS StoreManager.swift:
 *   Weekly:  productId = "com.wymas.playbook.sub.individual.weekly",  basePlanId = "weekly"  ($4.99/week, no trial)
 *   Annual:  productId = "com.wymas.playbook.sub.individual.annual",  basePlanId = "annual"  ($49.99/year, no trial)
 */
class PlayBillingManager(
    context: Context,
    private val onEntitlementChanged: (isPro: Boolean, displayPrices: Map<String, String>, purchaseTokensJson: String) -> Unit,
    private val onPurchaseResult: (success: Boolean, plan: String) -> Unit
) : PurchasesUpdatedListener {

    companion object {
        private const val TAG = "PlaySaveBilling"

        const val WEEKLY_PRODUCT_ID = "com.wymas.playbook.sub.individual.weekly"
        const val ANNUAL_PRODUCT_ID = "com.wymas.playbook.sub.individual.annual"
        const val WEEKLY_BASE_PLAN_ID = "weekly"
        const val ANNUAL_BASE_PLAN_ID = "annual"

        val PRODUCT_IDS = listOf(WEEKLY_PRODUCT_ID, ANNUAL_PRODUCT_ID)

        fun productIdForPlan(plan: String): String? = when (plan) {
            "weekly" -> WEEKLY_PRODUCT_ID
            "annual" -> ANNUAL_PRODUCT_ID
            else -> null
        }

        fun basePlanIdForPlan(plan: String): String? = when (plan) {
            "weekly" -> WEEKLY_BASE_PLAN_ID
            "annual" -> ANNUAL_BASE_PLAN_ID
            else -> null
        }
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val productDetailsByPlan = mutableMapOf<String, ProductDetails>()
    private val displayPrices = mutableMapOf<String, String>()

    @Volatile
    var isPro: Boolean = false
        private set

    @Volatile
    private var activePlanInFlight: String? = null

    private var reconnectAttempt = 0

    private val billingClient: BillingClient = BillingClient.newBuilder(context.applicationContext)
        .setListener(this)
        .enableAutoServiceReconnection()
        .enablePendingPurchases(
            PendingPurchasesParams.newBuilder()
                .enableOneTimeProducts()
                .enablePrepaidPlans()
                .build()
        )
        .build()

    fun start() {
        scope.launch {
            if (ensureConnected()) {
                loadProducts()
                refreshEntitlements()
            }
        }
    }

    fun onResume() {
        scope.launch {
            if (ensureConnected()) {
                if (productDetailsByPlan.size < PRODUCT_IDS.size) loadProducts()
                refreshEntitlements()
            }
        }
    }

    fun destroy() {
        try {
            billingClient.endConnection()
        } catch (_: Exception) {
        }
    }

    private suspend fun ensureConnected(): Boolean {
        if (billingClient.isReady) return true
        return suspendCancellableCoroutine { cont ->
            billingClient.startConnection(object : BillingClientStateListener {
                override fun onBillingSetupFinished(result: BillingResult) {
                    if (result.responseCode == BillingClient.BillingResponseCode.OK) {
                        reconnectAttempt = 0
                        if (cont.isActive) cont.resume(true)
                    } else {
                        Log.w(TAG, "Billing setup failed: ${result.responseCode} ${result.debugMessage}")
                        if (cont.isActive) cont.resume(false)
                    }
                }

                override fun onBillingServiceDisconnected() {
                    Log.w(TAG, "Billing service disconnected")
                    if (cont.isActive) cont.resume(false)
                    scheduleReconnect()
                }
            })
        }
    }

    private fun scheduleReconnect() {
        val delayMs = (1000L * (1 shl reconnectAttempt.coerceAtMost(4)))
        reconnectAttempt++
        scope.launch {
            delay(delayMs)
            if (ensureConnected()) {
                loadProducts()
                refreshEntitlements()
            }
        }
    }

    private suspend fun loadProducts() {
        if (!billingClient.isReady) return
        val productList = PRODUCT_IDS.map { id ->
            QueryProductDetailsParams.Product.newBuilder()
                .setProductId(id)
                .setProductType(BillingClient.ProductType.SUBS)
                .build()
        }
        val params = QueryProductDetailsParams.newBuilder()
            .setProductList(productList)
            .build()

        val (billingResult, result) = suspendCancellableCoroutine<Pair<BillingResult, QueryProductDetailsResult>> { cont ->
            billingClient.queryProductDetailsAsync(params, object : ProductDetailsResponseListener {
                override fun onProductDetailsResponse(
                    billingResult: BillingResult,
                    queryProductDetailsResult: QueryProductDetailsResult
                ) {
                    if (cont.isActive) cont.resume(billingResult to queryProductDetailsResult)
                }
            })
        }
        if (billingResult.responseCode != BillingClient.BillingResponseCode.OK) {
            Log.w(TAG, "queryProductDetails failed: ${billingResult.responseCode} ${billingResult.debugMessage}")
            return
        }

        for (unfetched in result.unfetchedProductList) {
            Log.w(TAG, "Play product unavailable: ${unfetched.productId} (status ${unfetched.statusCode})")
            for ((plan, cached) in productDetailsByPlan.entries.toList()) {
                if (cached.productId == unfetched.productId) {
                    productDetailsByPlan.remove(plan)
                    displayPrices.remove(plan)
                }
            }
        }

        val list = result.productDetailsList
        for (details in list) {
            val plan = when (details.productId) {
                WEEKLY_PRODUCT_ID -> "weekly"
                ANNUAL_PRODUCT_ID -> "annual"
                else -> continue
            }
            productDetailsByPlan[plan] = details
            val offer = selectOffer(details, basePlanIdForPlan(plan))
            val price = offer?.pricingPhases?.pricingPhaseList?.lastOrNull()?.formattedPrice
            if (!price.isNullOrBlank()) {
                displayPrices[plan] = price
            }
        }
    }

    private fun selectOffer(
        details: ProductDetails,
        preferredBasePlanId: String?
    ): ProductDetails.SubscriptionOfferDetails? {
        val offers = details.subscriptionOfferDetails.orEmpty()
        if (offers.isEmpty()) return null
        if (!preferredBasePlanId.isNullOrBlank()) {
            offers.firstOrNull { it.basePlanId == preferredBasePlanId && it.offerId == null }
                ?.let { return it }
            offers.firstOrNull { it.basePlanId == preferredBasePlanId }
                ?.let { return it }
        }
        return offers.firstOrNull { it.offerId == null } ?: offers.first()
    }

    suspend fun refreshEntitlements(): Boolean {
        if (!ensureConnected()) {
            emitEntitlement(isPro, emptyList())
            return isPro
        }
        val params = QueryPurchasesParams.newBuilder()
            .setProductType(BillingClient.ProductType.SUBS)
            .build()
        val result = billingClient.queryPurchasesAsync(params)
        if (result.billingResult.responseCode != BillingClient.BillingResponseCode.OK) {
            Log.w(TAG, "queryPurchasesAsync failed: ${result.billingResult.debugMessage}")
            emitEntitlement(isPro, emptyList())
            return isPro
        }

        val active = mutableListOf<Purchase>()
        for (purchase in result.purchasesList) {
            if (purchase.purchaseState == Purchase.PurchaseState.PURCHASED &&
                purchase.products.any { it in PRODUCT_IDS }
            ) {
                if (!purchase.isAcknowledged) {
                    val ackParams = AcknowledgePurchaseParams.newBuilder()
                        .setPurchaseToken(purchase.purchaseToken)
                        .build()
                    val ackRes = billingClient.acknowledgePurchase(ackParams)
                    if (ackRes.responseCode != BillingClient.BillingResponseCode.OK) {
                        Log.w(TAG, "acknowledgePurchase failed: ${ackRes.debugMessage}")
                    }
                }
                active.add(purchase)
            }
        }

        isPro = active.isNotEmpty()
        emitEntitlement(isPro, active)
        return isPro
    }

    private fun emitEntitlement(pro: Boolean, activePurchases: List<Purchase>) {
        val tokensArr = JSONArray()
        for (p in activePurchases) {
            val obj = JSONObject().apply {
                put("productId", p.products.firstOrNull() ?: "")
                put("purchaseToken", p.purchaseToken)
                put("orderId", p.orderId ?: "")
                put("autoRenewing", p.isAutoRenewing)
            }
            tokensArr.put(obj)
        }
        onEntitlementChanged(pro, HashMap(displayPrices), tokensArr.toString())
    }

    fun purchase(activity: Activity, plan: String) {
        scope.launch {
            if (!ensureConnected()) {
                onPurchaseResult(false, plan)
                return@launch
            }
            if (!productDetailsByPlan.containsKey(plan)) {
                loadProducts()
            }
            val details = productDetailsByPlan[plan]
            val offer = details?.let { selectOffer(it, basePlanIdForPlan(plan)) }
            if (details == null || offer == null) {
                Log.w(TAG, "No Play product/offer found for plan=$plan")
                onPurchaseResult(false, plan)
                return@launch
            }

            activePlanInFlight = plan
            val productParams = BillingFlowParams.ProductDetailsParams.newBuilder()
                .setProductDetails(details)
                .setOfferToken(offer.offerToken)
                .build()
            val flowParams = BillingFlowParams.newBuilder()
                .setProductDetailsParamsList(listOf(productParams))
                .build()

            val launchResult = billingClient.launchBillingFlow(activity, flowParams)
            if (launchResult.responseCode != BillingClient.BillingResponseCode.OK) {
                activePlanInFlight = null
                Log.w(TAG, "launchBillingFlow failed: ${launchResult.responseCode} ${launchResult.debugMessage}")
                onPurchaseResult(false, plan)
            }
        }
    }

    fun restore() {
        scope.launch {
            val pro = refreshEntitlements()
            onPurchaseResult(pro, "restore")
        }
    }

    override fun onPurchasesUpdated(billingResult: BillingResult, purchases: MutableList<Purchase>?) {
        val plan = activePlanInFlight ?: "unknown"
        activePlanInFlight = null

        when (billingResult.responseCode) {
            BillingClient.BillingResponseCode.OK -> {
                scope.launch {
                    var anyPurchased = false
                    for (p in purchases.orEmpty()) {
                        if (p.purchaseState == Purchase.PurchaseState.PURCHASED) {
                            anyPurchased = true
                            if (!p.isAcknowledged) {
                                val ack = AcknowledgePurchaseParams.newBuilder()
                                    .setPurchaseToken(p.purchaseToken)
                                    .build()
                                billingClient.acknowledgePurchase(ack)
                            }
                        }
                    }
                    val pro = refreshEntitlements()
                    onPurchaseResult(anyPurchased || pro, plan)
                }
            }
            BillingClient.BillingResponseCode.ITEM_ALREADY_OWNED -> {
                scope.launch {
                    val pro = refreshEntitlements()
                    onPurchaseResult(pro, plan)
                }
            }
            BillingClient.BillingResponseCode.USER_CANCELED -> {
                onPurchaseResult(false, plan)
            }
            else -> {
                Log.w(TAG, "onPurchasesUpdated error: ${billingResult.responseCode} ${billingResult.debugMessage}")
                onPurchaseResult(false, plan)
            }
        }
    }
}
