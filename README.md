# Rachana Boutique

## Sync environment variables to Vercel Preview

From the repository root, run:

```powershell
node scripts/sync-vercel-preview.cjs
```

Run this after changing `client/.env` or `server/.env`, before pushing code or redeploying. It syncs non-empty variables to the corresponding Vercel projects as Preview overrides for the `ios-display-issue` branch only. Production is not updated. New values apply to the next deployment, not existing deployments. Frontend keys containing `SECRET`, `PASSWORD`, `PRIVATE`, or `TOKEN` are skipped.

To see which keys would be synced without changing Vercel, run:

```powershell
node scripts/sync-vercel-preview.cjs --dry-run
```

The command requires Node.js, installed server dependencies (`npm install` in `server`), the Vercel CLI, a Vercel login, and each folder linked to its corresponding Vercel project. Keep `.env` files out of Git and never put backend secrets in `VITE_` variables.
