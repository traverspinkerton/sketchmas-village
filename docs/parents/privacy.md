# Sketch Village privacy notice for families

> US draft for review only. Describes the local prelaunch build. Do not publish with missing details or before testing the release and parent controls.

Effective date [DATE]. Sketch Village is operated by [LEGAL NAME, POSTAL ADDRESS, PHONE, PRIVACY EMAIL]. [LIST ALL OTHER OPERATORS OR CONFIRM SOLE OPERATOR.]

Sketch Village is a drawing game for children ages 4–10 and their grown-ups. A shared village saves drawings online. Please use made-up names and keep faces, school details, addresses and other personal information out of pictures.

## What happens when your family plays

- **On-screen drawings.** The app prepares your sketch on the device. Saving it to the village sends the cutout, a preview and details such as its name, greeting, movement and village position to our servers.
- **Paper drawings.** The browser game asks a grown-up to review photos before sending them. On mobile, taking or selecting a photo can start cloud processing right away. Cloudflare Workers AI helps identify and separate drawings, suggest names and greetings, and animate the result. The picture can include background details. The result can differ from the original or retain parts of the photo. We save the resulting character in the village.
- **Family play.** We keep the village code, name, settings, a scrambled password check and information needed to manage access. Anyone with the invitation and guest password can enter, see drawings and artist labels, and add drawings. The owner can access older artwork under Saved drawings and restore it to the village. Guests cannot browse saved drawings. Visitors can see each other's avatars, in-game movements and gestures. These movements describe positions inside the game.
- **Postcards.** A grown-up can save or send a picture of the village. Other visitors and their artwork can appear. Anyone receiving a copy can keep or forward it. The prelaunch build disables public drawing links.
- **On your device.** The game remembers recent villages, access credentials, preferences and trail progress. Other people using the same device may see this information or enter saved villages.
- **Running the service.** Cloudflare hosts our website, game services and storage. Network requests include an IP address. We use a code derived from the address or network, village identifiers and daily counts to limit AI processing. Families sharing a network may share a limit. [VERIFY INFRASTRUCTURE LOGS, IDENTIFIER SAFEGUARDS, ANY OTHER RECIPIENTS AND THEIR PURPOSES.]

## How long information stays

[RELEASE BLOCKER. Insert the verified retention schedule here, including each purpose, business need and deletion deadline.] The current build keeps saved artwork and village records without an automatic expiration. Removing a drawing starts server cleanup. Daily AI usage records from previous days are cleared when the next usage check runs. [CONFIRM ORIGINAL PHOTO, PREVIEW, MODEL PROVIDER, NETWORK LOG, SESSION, BACKUP AND SUPPORT RETENTION AND DELETION.]

## Choices for grown-ups

You can skip photos and draw on screen. Turn off camera access in device settings if you prefer. The owner can remove individual drawings and change the guest password. To review your child's information, ask for deletion, withdraw permission or stop further collection or use, visit [family data requests](delete.md) or contact [VERIFIED PRIVACY CHANNEL]. [INSERT TESTED PARENT VERIFICATION PROCEDURE, TIMING AND EFFECT ON FEATURES.]

[BEFORE RELEASE. Add the completed parent notice and consent process, optional mobile account and web sign-in data, payment records, reporting and support data, and analytics if introduced. Verify each service provider's role, processing, retention and permitted uses. Do not promise provider deletion or training restrictions until confirmed.]
