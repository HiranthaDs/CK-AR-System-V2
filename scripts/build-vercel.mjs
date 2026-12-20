import { spawnSync } from 'node:child_process'

// The production browser and API use the same Supabase project.
// This key is publishable client configuration, never a service-role secret.
const result = spawnSync('npm', ['run', 'build'], {
  stdio: 'inherit',
  env: {
    ...process.env,
    VITE_SUPABASE_URL: "https://khtmogtjyjpekftzkfcr.supabase.co",
    VITE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_X2B-A-vd5Ox1vS6ItcYJjg_VSxSEWoH",
    VITE_API_URL: '/api/v1',
  },
})
process.exit(result.status ?? 1)
