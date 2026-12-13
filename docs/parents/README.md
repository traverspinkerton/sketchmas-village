# Family draft review

These are internal US English drafts, outside the public site. The current deployment may differ from this checkout. All bracketed items require resolution. Have a children's privacy specialist review the actual release and drafts before inviting children.

| Draft | Proposed destination | Prepublication checks |
| --- | --- | --- |
| [Privacy](privacy.md) | /privacy | Confirm operator and provider contacts, recipient roles, data inventory, deletion deadlines and real parent controls. |
| [Terms](terms.md) | /terms | Confirm acceptance before contribution, enforcement, artwork license and one-time purchase disclosures. |
| [Support](support.md) | /support | Staff and test intake, safety escalation, in-app reporting, blocking and owner recovery. |
| [Family data requests](delete.md) | /delete | Test review, withdrawal, deletion, lost-device and guest-parent requests end to end. |

## Release checks

- Link the privacy notice prominently from the home screen and near collection points. Prepare a separate direct parent notice before collection. Document where verifiable parental consent and separate disclosure consent apply. A local math challenge does not establish parent identity. Review [16 CFR Part 312, especially §§ 312.4–6 and 312.10](https://www.ecfr.gov/current/title-16/chapter-I/subchapter-C/part-312) and [FTC COPPA guidance](https://www.ftc.gov/business-guidance/resources/complying-coppa-frequently-asked-questions).
- Confirm the cropped photo and any artist or character names sent to AI. Remove unnecessary fields. Add clear disclosure and required permission before sharing personal data with third-party AI. Verify child-facing sharing controls and reminders against [Apple App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/) and [Google Play Families policies](https://support.google.com/googleplay/android-developer/answer/9893335).
- Compare [cloud processing](../../worker/magic.ts), [upload and removal](../../worker/index.ts), [village records](../../worker/world.ts) and [usage keys](../../worker/limits.ts) with provider agreements and logs. Test deletion of images, old public cards, backups and local copies. Check that failed cleanup retries. Protect access credentials in request logs.
- Before adding mobile accounts, plan deletion initiation in the app and a working web request route. Test both with and without the original device. See [Apple account deletion](https://developer.apple.com/support/offering-account-deletion-in-your-app/) and [Google Play account deletion](https://support.google.com/googleplay/android-developer/answer/13327111).
