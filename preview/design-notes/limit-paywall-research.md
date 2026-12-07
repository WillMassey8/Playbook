# PlaySave limit paywall: research (Dec 6, 2026, CT)

Goal: the pop-up after 5 combined free actions (saves + shares). Saving locks; the feed stays free.
Images are in `refs/`. Notes come from looking at each screenshot plus the source's caption.

## Apps studied (with sources)

| # | App / screen | Source | Headline framing | Usage shown | Plans / default | CTA | Dismiss | Format | Legal / Restore |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Evernote: notebook limit (`refs/yum-evernote-notebook-limit.jpg`) | https://yum.design/patterns/paywall-ui | Black "LIMIT REACHED" tag, then gain: "Upgrade now to create more notebooks" | "Your current plan limits you to 1 notebooks" | 2: annual (filled, preselected, strike price) over monthly (outlined) | Full-width "Subscribe annually" | Green underlined "Exit and don't create notebook" right under the headline | Full screen | Auto-renew text above the plans |
| 2 | Headspace: trial paywall (`refs/yum-headspace-paywall.jpg`) | https://yum.design/patterns/paywall-ui | Gain: "First 14 days free" | none | 2: Annual "Best Value" preselected (orange), Monthly grey | Full-width pill "Try free and subscribe" | X top left + "Cancel anytime in Settings" | Rounded sheet | Cancel line under CTA |
| 3 | Todoist: upgrade (`refs/yum-todoist-upgrade-paywall.jpg`) | https://yum.design/patterns/paywall-ui | Gain: "Upgrade to Pro" | Beginner vs Pro limit table | 2: Yearly preselected, red border + check + "SAVE 29%" pill; Monthly plain | "Start free trial" | Back arrow | Full screen | "Cancel anytime" + Privacy Policy + Terms |
| 4 | Notion: plans (`refs/yum-notion-plans.jpg`) | https://yum.design/patterns/paywall-ui | "1 member limit" pill | the limit pill | 2 side by side, yearly preselected | "Subscribe for $239.99 / year" (price in the button) | X | Sheet | Restore subscription, Terms, Privacy links under CTA |
| 5 | Asana: features lapsed (`refs/yum-asana-downgrade-sheet.jpg`) | https://yum.design/patterns/paywall-ui | Loss-aversion: "Keep your favorite features" | none | none | Full-width "Learn more" | X + full-width outlined "Maybe later" | Bottom sheet over the dimmed task list | n/a |
| 6 | Target Circle: join sheet (`refs/yum-target-circle-join-sheet.jpg`) | https://yum.design/patterns/paywall-ui | Gain: "Join for free to save even more" | none | one | Full-width red "Join for free!" | X + "Don't join" + "Maybe later" as full-width buttons | Bottom sheet | Terms / Privacy links inline |
| 7 | Patreon: locked post (`refs/yum-patreon-locked-post.jpg`) | https://yum.design/patterns/paywall-ui | "Enjoy this preview" | lock icon | none | Black "Join to unlock" | Content stays scrollable behind the card | Floating card over the content | n/a |
| 8 | Duolingo: Super (`refs/yum-duolingo-paywall-super.jpg`) | https://yum.design/patterns/paywall-ui ; Verge on hearts/energy https://www.theverge.com/news/665315/duolingo-hearts-energy-system | Gain: "Unlimited lessons." | Out of hearts/energy before this | one | Full-width "Start my free week" | X | Full screen | n/a |
| 9 | CapCut: Ultra (`refs/yum-capcut-ultra-paywall-2.jpg`) | https://yum.design/patterns/paywall-ui | Gain: "More Credits Greater Value" + check list | credits | one plan card | Full-width gradient "Upgrade" | X | Full screen | n/a |
| 10 | Linear: usage limit (`refs/nicelydone-linear-usage-limit.png`) | https://nicelydone.club/examples/screens/6e57598f-6b89-4f41-94ad-171a58262785 | Loss: "Your workspace has exceeded the usage limit" | Red meter "265 / 250 issues" | n/a (paid feature list) | "Choose a plan" | Worded "Dismiss" next to the CTA | Modal over the dimmed app | n/a |
| 11 | Relume: project limit (`refs/nicelydone-relume-project-limit.png`) | https://nicelydone.club/examples/tags/upgrade-modal | "Upgrade required" tag + gain "Create unlimited projects" | Banner "You have 0 projects left" | n/a | "Upgrade to Pro" | X | Modal | n/a |
| 12 | Habitify: 3-habit limit (`refs/sr-habitify-habit-limit.webp`) | https://screenrove.com/patterns/upgrade-prompts | Limit named: "This free version only supports 3 habits" | the number | n/a | "View all Billing Options" | "Cancel" | Small alert | n/a |
| 13 | Superlist: list limit (`refs/sr-superlist-list-limit.webp`) | https://screenrove.com/patterns/upgrade-prompts | "Need more lists? You've hit your limit with 5 free lists" | the number | 2 plans, Monthly / Yearly toggle | "Upgrade" | X | Modal | n/a |
| 14 | Taskade: out of credits (`refs/sr-taskade-agent-response.webp`) | https://screenrove.com/patterns/upgrade-prompts | "You're out of AI credits" / "Your work is saved." | credit count | n/a | "Upgrade Plan" | "Ignore" | Inline card | n/a |
| 15 | Tinder: out of likes (text evidence) | https://onimator.com/tinder-swipe-limit/ ; https://social.techjunkie.com/tinder-out-of-likes/ | "You're out of likes" + countdown | countdown | Plus / Gold | Upgrade | You can still pass profiles and chat | Full screen card | n/a |
| 16 | ChatGPT: free limit (text evidence) | https://www.aiformortals.co/blog/chatgpt-free-plan-limit | Names the tool that ran out + what still works ("keep chatting") | reset time | Go / Plus | "Get Plus" | Keep chatting | Inline banner | n/a |

Apple HIG, In-App Purchase (https://developer.apple.com/design/human-interface-guidelines/in-app-purchase):
"Prompt people to subscribe at relevant times, like when they near their monthly limit of free content";
the sign-up screen must show the billing amount and period, with "a way for existing subscribers to sign in or restore purchases."

## Patterns that won (and how PlaySave uses them)

1. **Name the limit and show the count.** Evernote "LIMIT REACHED" tag, Linear 265/250 meter, Superlist "5 free lists",
   Relume "0 projects left", Habitify "3 habits". → Orange "Free limit reached" pill + 5-segment meter, "5 of 5 free saves and shares used".
2. **Bottom sheet over the screen they were on** for an in-context limit (Headspace, Asana, Target, Notion; Linear/Relume as modals).
   Full screen is for launch paywalls (Duolingo, CapCut, WHOOP). → Sheet over the dimmed feed.
3. **Say what still works.** Taskade "Your work is saved", Patreon keeps the preview, Tinder / ChatGPT keep the rest of the app. →
   Turf-green card: "The feed stays free. Keep watching and liking plays. Saving to your playbook is locked until you upgrade."
4. **Two plans, annual preselected with a savings pill, one full-width CTA.** Todoist (SAVE 29%), Headspace (Best Value), Evernote, Notion. →
   Yearly $49.99/year "Save 81%" selected; Weekly $4.99/week; "Unlock unlimited saves"; billed line under it (HIG: show amount + period).
5. **A worded way out under the CTA, not just an X.** Asana "Maybe later" (full-width outlined), Target "Maybe later", Evernote "Exit and don't…",
   Linear "Dismiss". → Full-width outlined "Keep browsing the feed / 🔒 Saving stays locked", plus a 44pt X.
   Footer: Restore Purchases · Terms · Privacy (Notion, Todoist, HIG).
