'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { fileManifest, resolveRendererBuild } = require('../src/ProductionAssistant.Desktop/lib/renderer-build');
const { requireRuntime } = require('../src/ProductionAssistant.Desktop/lib/electron-runtime');
const root = path.resolve(__dirname, '..');
const source = path.join(root, 'src/ProductionAssistant.Web/dist');
const rawEnvironment = (process.argv[2] || 'Development').trim();
const environment = rawEnvironment.toLowerCase() === 'production' ? 'Production' : 'Development';
const deployment = path.resolve(process.argv[3] || path.join(root, 'deployments', environment.toLowerCase()));
const target = path.join(deployment, 'Assets/Prototype');
const marker = JSON.parse(fs.readFileSync(path.join(deployment, 'runtime-environment.json'), 'utf8').replace(/^\uFEFF/, ''));
assert.equal(marker.environment, environment);
const sourceBuild = resolveRendererBuild(source), deployedBuild = resolveRendererBuild(target);
const expected = fileManifest(source);
assert.equal(sourceBuild.buildId, deployedBuild.buildId);
assert.deepEqual(fileManifest(sourceBuild.root), expected);
assert.deepEqual(fileManifest(deployedBuild.root), expected);
assert.equal(fs.existsSync(target), false, 'Legacy WinUI compatibility copy Assets/Prototype should not exist');
const launcherFile = environment === 'Production' ? 'Metis.lnk' : 'Metis（测试版）.lnk';
for (const requiredFile of [
  'ProductionAssistant.Sidecar.exe',
  'Assets/TencentSheet/runner.cjs',
  'Assets/ReportCenter/finereport-runner.cjs',
  'Assets/production-assistant-logo.ico',
  `appsettings.${environment}.json`,
  launcherFile,
]) {
  assert.equal(fs.existsSync(path.join(deployment, requiredFile)), true, `Missing required Sidecar asset: ${requiredFile}`);
}
for (const forbiddenFile of [
  'ProductionAssistant.exe',
  'ProductionAssistant.pri',
  'WebView2Loader.dll',
  'Microsoft.UI.Xaml.dll',
  'Microsoft.WindowsAppRuntime.dll',
]) {
  assert.equal(fs.existsSync(path.join(deployment, forbiddenFile)), false, `Unexpected WinUI/WebView2 artifact: ${forbiddenFile}`);
}
const runtime = requireRuntime(path.join(root, 'src/ProductionAssistant.Desktop/node_modules/electron'));
console.log(JSON.stringify({ environment: marker.environment, buildId: deployedBuild.buildId,
  sourceFiles: expected.length, immutableFiles: expected.length, missing: 0, changed: 0,
  runtime: runtime.version }, null, 2));
