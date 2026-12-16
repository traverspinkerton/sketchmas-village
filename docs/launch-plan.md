# Sketch Village launch plan

December 13, 2026 · US English first · Ages 4–10 with grown-up help · No developer accounts yet.

**Product decisions** — Free mobile play with one optional purchase for unlimited characters. No subscription or in-game advertising. Parent accounts are optional on mobile, required for cloud saves, sharing and browser play. Create accounts on mobile only. The first release should include private family invitations. Price and free character allowance are open.

**Local work so far** — Production frontend builds show a coming-soon site. The game remains available for local testing. New shared villages use a guest password and a separate owner credential stored on the creating device. These credentials are temporary access controls. They do not provide a verified parent account. Current clients still need the cloud to play. See [parent drafts](parents/README.md), [store copy](stores/listings.md) and [creative brief](stores/creative.md).

**Do not deploy this build over existing family data yet.** An old open village has no trusted owner and access will be denied. Existing locked villages have guest access only. Inventory existing owners and arrange recovery and migration first. The public game will be replaced by the landing page, though the Worker APIs will still be reachable. Before enabling browser play, require mobile-issued sessions on all game routes and APIs including deep links, media and live connections. Never authorize with a user agent or a local flag.

**Recommendation** — Market one moment. A drawing made with crayons takes its first steps beside the family’s avatar. Keep finger drawing available without a camera. Launch ad-free with private family play, no public gallery and no public drawing links. Hold paid acquisition until families return and the photo cost is measured. Use an evergreen village for the main campaign and seasonal variations later.

## 1. Address existing exposure first

The domain already serves New Village and Join Village. Treat the current service as public while preparing the stores.

- [ ] Check the deployed version, current families, outstanding links, data stores, logs and support channels. If protections are incomplete, limit new cloud uploads, public publishing and open enrollment server-side during remediation. Keep an owner support and deletion path. Preserve existing drawings and communicate changes.
- [x] Require passwords on new villages, keep names out of new invite URLs, restrict settings and deletion to the creating device, and disconnect guests when the password changes.
- [ ] Build verified adult ownership, recovery, expiring per-guest invitations and individual revocation. Keep the puzzle as a local convenience only.
- [x] Disable public card publication and retrieval. Use generic previews and private, non-cacheable images. Previously cached copies may remain outside our control.
- [x] Keep up to 150 active creations and save older drawings in an owner-only archive. Tested simultaneous uploads, paged browsing, full and partial restoration, deletion and access restrictions on a local Worker.
- [ ] Verify the archive on physical devices, measure costs, and set storage safeguards for abuse before offering the paid unlock. The archive currently works without a purchase in development.

**Acceptance test** — With two devices and an older client, prove a guest cannot administer a village or delete another person’s drawing. Revoke access, reconnect and check images, previews and live updates. Delete a test village and verify storage cleanup, including failure retries and the documented backup expiry.

## 2. Decide what leaves the device

Both input paths need review. Finger sketches skip cloud vision but the finished artwork still goes to the village. Photos go to cloud AI and can include a face, school name or room. A non-AI fallback can also reveal photo content.

- [ ] Map photos, cutouts, names, greetings, village codes, presence, IP-derived usage keys, diagnostics, postcards and support messages. For each, document purpose, recipient, retention, deletion and who can see it. Verify Cloudflare and model terms, logging, training use, subprocessors and retention. Keep content and access tokens out of telemetry.
- [ ] Have a children’s privacy specialist review the US flow before recruiting children. Determine what requires direct parent notice and verifiable parental consent before collection, any separate disclosure consent, and how parents review, withdraw and delete data. Cover web and native. A math question or camera permission alone does not establish consent. See [FTC COPPA guidance](https://www.ftc.gov/business-guidance/resources/complying-coppa-frequently-asked-questions).
- [ ] Offer a first drawing before cloud setup by adding a local guest mode. Until available, complete required parent setup before upload. Remove artist names by default. Use presets for child-facing labels. Add a crop and preview before photo transmission, explain the AI provider and purpose, obtain required permission, strip metadata and review the result before sharing. Start with one photo at a time.
- [ ] Provide adult controls for sharing, joining, invitations, external links, postcard export and purchases. Show an age-appropriate safety reminder before exchanging artwork. Add terms and community rules before contribution, filtering, in-app reporting for drawings, people and AI results, immediate hide/block, a monitored review queue, escalation and removal. Include generated text and failed cutouts in tests.
- [ ] If the team cannot operate moderation or meet consent requirements in time, release a genuinely on-device solo edition first. Disable affected cloud features on the server too. Rework the marketing to show only shipping features.

Review [Apple guidelines §§1.2, 1.3, 5.1](https://developer.apple.com/app-store/review/guidelines/), [Play Families](https://support.google.com/googleplay/android-developer/answer/9893335), [user-generated content](https://support.google.com/googleplay/android-developer/answer/9876937) and [AI content](https://support.google.com/googleplay/android-developer/answer/13985936). Confirm AI-policy scope for the shipped feature. Decide Apple Kids Category and appropriate age band deliberately. Declare the real audience on Google Play. Reassess other countries before enabling distribution there, including website availability.

## 3. Start store work in parallel

| Workstream | Deliverable before release |
| --- | --- |
| Publisher | Verify Apple Developer and Play Console enrollment, seller identity, name availability, rights to art, fonts, sound and dependencies, agreements and any tax/banking setup. Reserve both app records. |
| Apple | Configure the blank team in [project.yml](../ios/project.yml), confirm app.sketchvillage.ios and version/build, validate an archive, inspect required-reason APIs and privacy manifests, verify camera and Photos messages, complete [App Privacy](https://developer.apple.com/app-store/app-privacy-details/), age rating and export compliance. Test on iPhone and iPad through TestFlight. |
| Google | Confirm app.sketchvillage.android. The project targets [API 36](https://developer.android.com/google/play/requirements/target-sdk). Verify [16 KB page compatibility](https://developer.android.com/guide/practices/page-sizes) for packaged Filament libraries. Require the upload key for store bundles because [Gradle](../android/app/build.gradle.kts) falls back to debug signing. Configure Play App Signing, test the delivered AAB, complete [Data safety](https://support.google.com/googleplay/android-developer/answer/10787469), target audience, content rating, ads and access declarations. |
| Both | Remove production debug controls and endpoint overrides. Check icons, accessibility, screenshots from each actual build, description, support contact, privacy URL and review notes. Supply a resettable demo, owned sample drawing, permission and parental-control instructions, and a reviewer path that survives quota exhaustion. If accounts are added, implement applicable account deletion flows. |

**Schedule risk** — For a [Google personal account created after Nov 13, 2023](https://support.google.com/googleplay/android-developer/answer/14151465), keep at least 12 testers continuously opted in for 14 days before applying for production access. Recruit 18–20 adults for attrition. Production approval and app review take additional time. Start adult testing with sample artwork as soon as a suitable build exists. If this applies, a simultaneous Christmas 2026 launch from a standing start is already out of reach.

## 4. Build a lightweight parent website

Keep sketchvillage.app as the canonical host. [Routing](../alchemy.run.ts) currently handles the root as game HTML with social metadata. Separate the landing page from the 3D bundle and preserve existing bookmarks, installed web app start behavior, API paths and compatible village links.

| Path | Job |
| --- | --- |
| / | Headline “Draw it on paper. Watch it walk.” Show a muted, captioned 10-second real gameplay loop with a static fallback. Follow with three steps, supported devices, pricing and limitations, family controls, FAQ and store buttons once live. Before release use a parent beta contact or a sample video. |
| /play | Full web play after authentication with a mobile-created parent account. No web signup. Load Filament only here or when entering a village. |
| /w/… | Invite handoff through verified Android App Links and iOS Universal Links with browser fallback. Test installed, uninstalled, expired, revoked and locked states. Keep invite identifiers out of analytics and previews. |
| /parents, /privacy, /terms | Explain exactly what is uploaded, who sees it, AI limitations, retention, parent choices, community rules and deletion. Link from the apps too. |
| /support, /delete | Monitored help, abuse reporting, recovery and deletion requests. Ask for minimal information. Avoid requesting original child photos by email. |

Check mobile load time, screen readers, reduced motion, social previews, search metadata, HTTPS and store links. Exclude private routes from indexing and enforce access independently. Use no ad pixels in the game. Don’t promise private, local or unlimited play until verified.

## 5. Prove reliability and costs

- [ ] Add tests and build checks to [deployment CI](../.github/workflows/deploy.yml), which currently type-checks before production deploy. Isolate staging data, protect the [drawings bucket](../alchemy.run.ts) from forced destruction, rehearse rollback and restore, and retain compatibility with installed clients.
- [ ] Test release builds on an older iPhone, iPad, budget Android phone, tablet and current devices. Cover camera denial, rotated photos, blank pages, dropped network, background/resume, low memory, crowded villages, cross-platform joins, deletion and quota exhaustion. Check both Android graphics backends and real Metal shadows. Record time to the first moving drawing, failed uploads, crashes and heat during a 20-minute session.
- [ ] Monitor aggregate AI attempts, retries, latency, failures, cost and quota refusals. [Current estimates](ai-costs.md) imply about $36 per 1,000 sample-like photos, or $0.36 for a family using ten. These are assumptions. [4,000 global points/day](../worker/limits.ts) allow about 1,000 simple look/lift pairs across all clients. Retries, extra characters and other calls change economics. This is no dollar ceiling.
- [ ] Choose a daily spending ceiling, alerts at 50/80/100%, a server switch for cloud processing and separate controls for invites and publishing. Keep finger drawing functional when AI rests. Name a support and incident owner before inviting families.
- [ ] Implement the one-time unlimited character unlock as an [Apple non-consumable](https://developer.apple.com/help/app-store-connect/reference/in-app-purchases-and-subscriptions/in-app-purchase-types/) and a [Google Play non-consumable](https://developer.android.com/google/play/billing/one-time-products). Test purchasing, pending transactions, restoration, refunds and offline launch. Define how the entitlement follows the optional parent account. Disclose any cloud processing limits before purchase and measure long-term AI costs per family.

## 6. Test the pitch, then spend

Use adult-created sample art, no identifiable children or village codes. Capture original footage in vertical and landscape formats. Show actual results and label time compression. Reuse the footage for store previews where allowed, the homepage and short organic posts.

1. **Paper reveal** — Open on the walking crayon dinosaur, cut back to the paper, show capture and reunion. “What would your drawing do if it could walk?”
2. **Family activity** — Two adults draw a pair of friends and see them meet on a tablet. “Make a village together.” Run only after private invitations work.
3. **No supplies** — Draw a wobbly star with a finger and follow it on the trail. “Start with one squiggle.”

Publish first through parent-facing craft communities that allow promotion, family activity newsletters and a few adult creators. Give creators a printable drawing prompt, a demo clip and clear sponsorship disclosure instructions. Keep in-game advertising out of v1. Avoid child targeting, retargeting, uploaded family lists and cross-app tracking.

**Suggested pilot thresholds, not industry benchmarks**

- Recruit 20 consented households after safety review. Observe whether 16 can create a moving friend without coaching, 18 can explain who sees the drawing and how to delete it, and 6 voluntarily return within seven days. Use parent interviews and opt-in diaries. Investigate every privacy misunderstanding. Require zero unresolved safety, data-loss or release-blocking issues.
- If the pilot passes and both listings are live, consider a capped $300 learning test. Run two creatives at $15 each per day for five days in one adult-facing channel. Reserve $150 to repeat the stronger concept or leave it unspent. No spending is authorized by this plan.
- Compare aggregate landing visits, store clicks, store-reported installs and voluntary parent feedback. Separate iOS and Android. Treat cross-source conversion as directional without reliable attribution. Stop for safety reports requiring containment, unstable uploads, capacity pressure or an exhausted budget. Until the paid unlock has proven sustainable, limit spending to research.

## 7. Release sequence

1. **Now** — Verify account type, regions and current deployment. Assign owner for safety and support. Start adult-only testing and capture sample footage.
2. **Before family beta** — Pass access, consent, deletion, moderation and spend-control tests. Publish the parent pages. Decide which cloud features pass.
3. **Before submission** — Finish real-device tests, family pilot, store forms, reviewer demo and any Play test requirement. Resolve findings. Use manual release controls where available.
4. **Quiet release** — Start in one approved market. Check live downloads, web handoff, camera flow, reporting and deletion on both stores. Monitor daily for a week before broad promotion.
5. **After week one** — Review parent feedback, repeat play, real cost per family and incidents. Choose whether to improve onboarding, change the allowance or begin the capped creative test. Keep a rollback and support owner available.
