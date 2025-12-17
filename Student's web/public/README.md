# VocabMaster (local dev & deploy)

Quick instructions for running and deploying the app locally and via GitHub Actions.

## Local development

From the project root, serve the `public/` folder. Two simple options:

- Python (if installed):

```powershell
# from project root
python -m http.server 5500 --directory .\public
```

- Node (no install required if you have `npx`):

```powershell
npx http-server .\public -p 5500
```

Open http://localhost:5500 in your browser.

Notes:
- Teacher login requires an existing Firebase Auth user (Sign-up is disabled in the UI). Create teacher accounts in the Firebase Console or via the Admin SDK.
- Avatars are uploaded to Firebase Storage when teachers upload image files from the edit modal. The app saves the Storage download URL in the student's Firestore document. If the browser can't access Storage for some reason, the app will fall back to storing a small data-URL in the document as a last resort.
- Students' per-answer results are saved to the `results` collection so teachers can review Answer History. The Firestore rules in `firestore.rules` allow client create of `results` entries and restrict read/update/delete to teacher accounts with the `teacher` custom claim.

## Firebase deploy (manual)

You can deploy the `public/` directory to Firebase Hosting with the Firebase CLI:

```powershell
# Install/ensure firebase-tools
npm install -g firebase-tools

# Login and select project
firebase login
firebase use --add  # choose your project

# Deploy hosting only
firebase deploy --only hosting
```

## GitHub Actions (recommended automatic deploy)

This repo includes a workflow `.github/workflows/firebase-hosting-deploy.yml` that uses a service account key saved as a repository secret named `FIREBASE_SERVICE_ACCOUNT`.

To enable CI deploys:

1. Create a Firebase service account with the `Firebase Hosting Admin` or equivalent role in GCP and generate a JSON key.
2. In your GitHub repo settings -> Secrets -> Actions, add a new secret `FIREBASE_SERVICE_ACCOUNT` containing the full JSON content of the key.
3. Push to the `main` branch (workflow triggers on push to `main`).

The workflow uses `FirebaseExtended/action-hosting-deploy` and deploys the `public/` folder.

## Firestore rules

See `firestore.rules` for a recommended starter ruleset. Review and adapt before going public — especially if you want students to be able to create or update documents directly. The rules require teacher-auth custom claim for write operations.

## Next steps I can help with

- Convert avatar storage to Firebase Storage (recommended for larger images).
- Prepare a secure workflow that uses GitHub OIDC instead of a long-lived service account key.
- Harden Firestore security rules to your exact needs.
