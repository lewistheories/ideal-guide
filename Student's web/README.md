# VocabMaster — Repository & CI setup

This project hosts the static `public/` site (vocabulary practice app) and includes a GitHub Actions workflow to deploy to Firebase Hosting.

If you want me to use GitHub for automatic deploys, follow these steps below. I cannot push to your GitHub account from here (no credentials), but I will prepare everything needed and guide you through the remaining human steps.

## Create a GitHub repository and push your code
Run these commands in PowerShell from the project root (`C:\Users\Lewis\Desktop\Student's web`):

```powershell
git init
git add --all
git commit -m "Initial project commit"
# Create the remote repo on GitHub (replace <your-repo-url> with the https URL shown by GitHub)
git remote add origin https://github.com/<your-username>/<your-repo>.git
git branch -M main
git push -u origin main
```

If you prefer to create the repo on the GitHub website first, copy the `git remote add origin ...` line they provide and run the last two commands.

## Enable CI deploys (GitHub Actions)
This repo already contains a workflow at `.github/workflows/firebase-hosting-deploy.yml` that deploys the `public/` folder when you push to `main`.

To enable it:

1. Create a Firebase service account with the `Firebase Hosting Admin` role and download the JSON key file.
2. In GitHub, go to your repository -> Settings -> Secrets and variables -> Actions -> New repository secret.
3. Add a secret named `FIREBASE_SERVICE_ACCOUNT` with the full contents of the JSON key (paste the JSON file contents).
4. Push to `main` — the workflow will run and deploy your site.

Alternative (recommended): Use GitHub OIDC to avoid storing JSON keys. I can help set that up if you want — it requires a little IAM setup in GCP.

## Notes
- `firebase.json` already contains cache headers for `index.html` and `assets/**` to reduce caching issues.
- If you want me to commit additional CI changes (OIDC workflow, test steps), tell me and I will add them.

If you want me to try to push automatically from here, provide the GitHub remote URL and confirm you want me to run `git push` (I cannot create a repo on your GitHub account without credentials). Otherwise, run the commands above and I'll help with the secret and debugging the workflow run.
