// Verify exactly the files customers will install. Requires Info-ZIP (included in Git Bash).
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const cwd = fileURLToPath(new URL('../', import.meta.url));
const read = name => readFileSync(new URL('../' + name, import.meta.url));
const original = JSON.parse(read('manifest.json'));
function files(dir) {
  return readdirSync(new URL('../' + dir, import.meta.url), { withFileTypes: true }).flatMap(entry => {
    const name = dir + '/' + entry.name;
    return entry.isDirectory() ? files(name) : [name];
  });
}
const sources = [...files('src'), ...files('icons')];
for (const variant of ['chromium', 'firefox']) {
  const archive = `dist/duet-translate-${original.version}-${variant}.zip`;
  const unzip = (...args) => execFileSync('unzip', args, { cwd });
  unzip('-tq', archive);
  const names = unzip('-Z1', archive).toString().trim().split(/\r?\n/);
  assert.deepEqual(names.sort(), ['manifest.json', ...sources].sort());
  const expected = structuredClone(original);
  if (variant === 'chromium') {
    delete expected.browser_specific_settings;
    delete expected.background.scripts;
  } else delete expected.background.service_worker;
  assert.deepEqual(JSON.parse(unzip('-p', archive, 'manifest.json')), expected);
  for (const name of sources) assert.ok(unzip('-p', archive, name).equals(read(name)), `${archive}: ${name} differs`);
  console.log(`${archive} OK (${names.length} files)`);
}
