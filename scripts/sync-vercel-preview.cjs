// Sync to branch-specific Preview overrides so Production variables are untouched.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const dotenv = require('../server/node_modules/dotenv');

const root = path.resolve(__dirname, '..');
const branch = 'ios-display-issue';
const dryRun = process.argv.includes('--dry-run');
const projects = [
  { dir: 'client', name: 'rachana-boutique-frontend' },
  { dir: 'server', name: 'rachana-boutique-backend' },
];

let failures = 0;
for (const project of projects) {
  const dir = path.join(root, project.dir);
  const link = JSON.parse(fs.readFileSync(path.join(dir, '.vercel', 'project.json'), 'utf8'));
  if (link.projectName !== project.name) throw new Error(`Unexpected Vercel project for ${project.dir}`);
  const variables = dotenv.parse(fs.readFileSync(path.join(dir, '.env')));
  console.log(`\n${project.name}: Preview branch ${branch}${dryRun ? ' (dry run)' : ''}`);
  for (const [name, value] of Object.entries(variables)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error(`Invalid key in ${project.dir}/.env`);
    if (project.dir === 'client' && /SECRET|PASSWORD|PRIVATE|TOKEN/i.test(name)) {
      console.log(`  ${name}: skipped (secret must not be sent to the frontend)`);
      continue;
    }
    if (!value) { console.log(`  ${name}: skipped (empty)`); continue; }
    if (dryRun) { console.log(`  ${name}: ready`); continue; }
    // Values travel only via stdin, never command-line arguments or output.
    const result = spawnSync('vercel', ['env', 'add', name, 'preview', branch, '--force'], {
      cwd: dir, input: value, encoding: 'utf8', shell: process.platform === 'win32',
      stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    });
    if (result.status === 0) console.log(`  ${name}: synced`);
    else { console.error(`  ${name}: failed (Vercel exit ${result.status ?? 'unknown'})`); failures++; }
  }
}
if (failures) { console.error(`\n${failures} variable(s) failed; run the command again after checking Vercel access.`); process.exitCode = 1; }
else console.log(dryRun ? '\nNo changes made.' : '\nSync complete. New Preview deployments use these values.');
