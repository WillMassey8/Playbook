import WebKit

/// Injected into every frame (incl. cross-origin Instagram/Facebook embed iframes)
/// to start muted, inline, looping playback without a tap.
enum EmbedAutoplay {
    static let source = #"""
(function(){
  var h = location.hostname;
  if (!/(^|\.)(instagram\.com|facebook\.com|fbcdn\.net)$/.test(h)) return;
  if (window.__pbAuto) return; window.__pbAuto = 1;
  var t0 = Date.now();
  function diag(ev, extra){ try{ window.webkit.messageHandlers.pbdiag.postMessage({host:h, path:location.pathname.slice(0,60), ev:ev, ms:Date.now()-t0, x:extra||''}); }catch(e){} }
  diag('inject');
  var clicked = 0, playing = 0;
  function prep(v){
    if (v.__pb) return; v.__pb = 1;
    v.muted = true; v.defaultMuted = true; v.setAttribute('muted',''); v.setAttribute('playsinline',''); v.setAttribute('webkit-playsinline','');
    v.playsInline = true; v.loop = true; v.controls = false;
    v.addEventListener('playing', function(){ fill(v); if(!playing){playing=1; diag('playing', v.currentSrc.slice(0,60)); } try{ parent.postMessage({pbEmbed:'playing'}, '*'); }catch(e){} });
    v.addEventListener('ended', function(){ v.currentTime = 0; v.play().catch(function(){}); });
    v.addEventListener('pause', function(){ setTimeout(function(){ if (v.paused) v.play().catch(function(){}); }, 50); });
    diag('video-found', (v.currentSrc||v.src||'').slice(0,60));
  }
  // Once playing, show only the video: full-frame, no embed chrome.
  function fill(v){
    var st = document.createElement('style');
    st.textContent = 'html,body{background:#000!important;overflow:hidden!important}' +
      'video.__pbfill{position:fixed!important;inset:0!important;width:100vw!important;height:100vh!important;object-fit:contain!important;z-index:2147483646!important;background:#000!important;pointer-events:none!important}' +
      'body *{visibility:hidden!important} video.__pbfill{visibility:visible!important}';
    document.head.appendChild(st);
    v.classList.add('__pbfill');
  }
  function kick(){
    var vs = document.querySelectorAll('video');
    vs.forEach(function(v){ prep(v); if (v.paused) v.play().then(function(){}).catch(function(e){ diag('play-err', String(e).slice(0,80)); }); });
    if (!vs.length && clicked < 3) {
      var b = document.querySelector('[aria-label*="Play" i], [aria-label*="play" i], .videoSpritePlayButton, [data-testid*="play" i], .Embed .EmbedVideo, a.EmbeddedMediaVideo, div[role="button"] i[data-visualcompletion]');
      if (b) { clicked++; diag('click', (b.getAttribute('aria-label')||b.className||'').toString().slice(0,60));
        ['pointerdown','mousedown','pointerup','mouseup','click'].forEach(function(n){ try{ b.dispatchEvent(new MouseEvent(n,{bubbles:true,cancelable:true,view:window})); }catch(e){} }); }
    }
  }
  // The app calls this through WKWebView.evaluateJavaScript, which WebKit runs as a
  // user gesture, so play() (and IG's own play control) work even in Low Power Mode.
  window.__pbKickEmbed = function(){ clicked = 0; kick(); };
  new MutationObserver(kick).observe(document.documentElement, {childList:true, subtree:true});
  document.addEventListener('DOMContentLoaded', kick);
  setInterval(kick, 700);
  // Owner disabled embedding (no <video> ever appears): tell the app.
  setTimeout(function(){ if (!document.querySelector('video')) { diag('unavailable'); try{ parent.postMessage({pbEmbed:'unavailable'}, '*'); }catch(e){} } }, 6000);
  setTimeout(function(){ diag('state', 'videos='+document.querySelectorAll('video').length+' playing='+playing+' clicks='+clicked+' links='+document.querySelectorAll('a').length); }, 8000);
})();
"""#
    static var userScript: WKUserScript {
        WKUserScript(source: source, injectionTime: .atDocumentEnd, forMainFrameOnly: false)
    }
}
