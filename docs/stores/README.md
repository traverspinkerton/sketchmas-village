# Sketch Village store submission checklist

US English · families with children ages 4–10 · free download with a permanent optional purchase · adult-facing marketing · December 13, 2026

**Status** — Neither publisher account exists yet. Nothing in this folder has been submitted. [Listing copy](listings.md) and the [capture and campaign brief](creative.md) are drafts. They do not confer approval, enable purchases or create a mobile login.

## Start enrollment now

- [ ] Choose the individual or legal organization that will appear as seller. Review the name and contact information that each store will display. Verify rights to Sketch Village, the domain, audio, artwork, fonts and sample drawings.
- [ ] Complete [Apple Developer enrollment](https://developer.apple.com/programs/enroll/) and [Google Play Console registration](https://support.google.com/googleplay/android-developer/answer/6112435). The actual publisher handles identity checks, legal agreements, fees, payments profile, banking and tax details. Keep credentials outside the repository.
- [ ] Create both app records after confirming the identifiers below. Set US availability and English (US). Enable manual release or managed publishing where applicable. US store availability alone does not limit who can reach the website and API.
- [ ] For a new personal Google Play account, plan for at least 12 testers opted in continuously for 14 days in a closed test, then apply for production access. Recruit 18–20 adults to allow for dropouts. Collect real feedback on setup, drawing and return visits. Approval takes additional time. See [Google’s test requirements](https://support.google.com/googleplay/android-developer/answer/14151465).

## Before testing with families

- [ ] Verify parent notice and any required consent before collecting or disclosing children's information. A grown-up puzzle alone does not establish parental consent. Confirm processing, retention and deletion with the AI and storage providers. Get a children’s privacy review. Start with [FTC guidance](https://www.ftc.gov/business-guidance/resources/complying-coppa-frequently-asked-questions).
- [ ] Test a clean install, optional parent setup, guest experience, invitation revocation, recovery after device loss, authorized deletion and failure handling. The prototype uses a village password and a device-held owner token. Confirm any account, cloud-save and browser promises against the actual release. Keep web play unavailable until a mobile-created parent account can authorize it.
- [ ] Require adult control of exchanges, invitations, exports, purchases and links. Provide a safety reminder before freeform sharing. Review user-created drawings, labels and AI output for inappropriate content. Verify reporting, blocking, removal, human escalation and a monitored contact. Check [Apple review rules](https://developer.apple.com/app-store/review/guidelines/), [Play Families](https://support.google.com/googleplay/android-developer/answer/9893335), [user-generated content](https://support.google.com/googleplay/android-developer/answer/9876937) and [AI content policy](https://support.google.com/googleplay/android-developer/answer/13985936).
- [ ] Publish reviewed privacy, support, terms and deletion pages with working links and operator details. For account creation, implement [Apple’s in-app deletion path](https://developer.apple.com/support/offering-account-deletion-in-your-app/) and [Google’s in-app and web deletion paths](https://support.google.com/googleplay/android-developer/answer/13327111). Test each from start to finish.
- [ ] Compare the installed apps’ network traffic and SDKs against disclosures for photos, drawings, names, guest and owner identifiers, crash reports, purchase data and server logs. Verify camera denial still allows finger drawing. Confirm the shipping apps contain no ad placements.

## Configure the one-time unlock

- [ ] Decide the free character allowance, US price, whether the purchase covers a village or a parent’s library, cross-device behavior and any processing limits. Do not sell an unlimited library while new drawings can be rejected at a fixed total. Separate visible characters from saved artwork and test a collection above 150.
- [ ] Suggested store product ID in each console — `unlimited_characters`. Use [Apple Non-Consumable](https://developer.apple.com/help/app-store-connect/reference/in-app-purchases-and-subscriptions/in-app-purchase-types/) and [Google Play non-consumable one-time product](https://developer.android.com/google/play/billing/one-time-products). The proposed ID is unregistered. Submit the [first Apple purchase with the app version](https://developer.apple.com/help/app-store-connect/manage-submissions-to-app-review/submit-an-in-app-purchase/).
- [ ] Test localized prices, parental authorization, cancellation, pending payment, verification, duplicate delivery, restoration after reinstall and refund handling. On Android, [acknowledge a verified purchase](https://developer.android.com/google/play/billing/integrate) and leave it unconsumed. Ensure an unsuccessful purchase never destroys artwork. Verify a parent can restore on the same store without a separate Sketch Village login.
- [ ] Run Apple sandbox and Play license tests from signed builds. Attach the purchase screenshot, review instructions and product metadata. Keep every purchase claim out of the listing until this passes.

## Platform checks

| Apple App Store | Google Play |
| --- | --- |
| Confirm `app.sketchvillage.ios`, development team, signing, current SDK and archive validation. Source version is 1.0, build 2. | Confirm `app.sketchvillage.android`, Play App Signing and upload certificate. Source version is 0.2.0, code 2. Verify the final AAB uses the upload key. Gradle currently falls back to the debug key. |
| Choose the [Kids Category age band](https://developer.apple.com/app-store/kids-apps/) best supported by testing. Consider 6–8 as the primary group. Complete the separate age rating questionnaire honestly. | Complete [target audience](https://support.google.com/googleplay/android-developer/answer/9285070) for the intended groups spanning 4–10. Include only groups actually supported. Complete IARC, ads, app access and content declarations. |
| Inspect usage descriptions, privacy manifests, export compliance and [App Privacy answers](https://developer.apple.com/app-store/app-privacy-details/). Test on real iPhone and iPad through TestFlight. | Complete [Data safety](https://support.google.com/googleplay/android-developer/answer/10787469). Confirm [target API](https://developer.android.com/google/play/requirements/target-sdk) and [16 KB page support](https://developer.android.com/guide/practices/page-sizes) for Filament. Test Play-delivered builds on phone and tablet. |
| Check the existing 1024 × 1024 RGB icon at small sizes on real home screens. Supply actual iPhone and iPad screenshots. | The existing web icon is a 512 × 512 RGBA candidate. Verify appearance and brand consistency with the native launcher. Prepare the 1024 × 500 feature graphic and Android screenshots. |

## Reviewer handoff

Provide temporary, resettable demo access in the consoles only. Keep the backend available throughout review. Prepare two separate test devices, an adult-created dinosaur photo and a clean demo village. Include any required account credentials and explain how to complete parent setup. Never supply a real family’s village.

1. Create a test village, choose a season and set a guest password. Verify finger drawing with the camera denied.
2. Open Draw, make a simple friend, choose a movement and bring it to life. Reopen the village to verify persistence.
3. With the provided sample, explain photo processing and complete required parent approval. Show the arrival and the reporting path.
4. Join from a second device. Demonstrate that a guest cannot delete artwork or change settings. Change guest access and verify the visitor disconnects.
5. Document the exact release menu paths for the purchase, restoration, reporting, support and deletion. Verify these paths on the submitted builds before pasting the notes into the consoles.

Keep listings unpublished until the review team has everything needed, both builds pass the agreed release checks and the publisher approves release. No campaign should link to an unavailable listing.
