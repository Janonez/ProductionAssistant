'use strict';

const path = require('node:path');

function parseEnvironment(argv, env) {
  let value = env.PRODUCTIONASSISTANT_ENVIRONMENT ?? 'Development';
  for (let index = 0; index < argv.length; index++) {
    if (argv[index] === '--environment') {
      value = argv[index + 1];
      break;
    }
    if (argv[index].startsWith('--environment=')) {
      value = argv[index].slice('--environment='.length);
      break;
    }
  }
  const normalized = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (normalized === 'development') return 'Development';
  if (normalized === 'production') return 'Production';
  throw new Error('不支持运行环境');
}

function parseDeploymentRoot(argv = [], env = {}) {
  for (let index = 0; index < argv.length; index++) {
    if (argv[index] === '--deployment') {
      const value = argv[index + 1];
      if (typeof value !== 'string' || !value.trim()) {
        throw new Error('缺少发布目录参数');
      }
      return path.resolve(value.trim());
    }
    if (typeof argv[index] === 'string' && argv[index].startsWith('--deployment=')) {
      const value = argv[index].slice('--deployment='.length);
      if (!value.trim()) {
        throw new Error('缺少发布目录参数');
      }
      return path.resolve(value.trim());
    }
  }
  const envValue = env?.PRODUCTIONASSISTANT_DEPLOYMENT;
  if (typeof envValue === 'string' && envValue.trim()) {
    return path.resolve(envValue.trim());
  }
  return null;
}

function resolveSidecarPath(baseDir, env, argv = []) {
  if (env.PRODUCTIONASSISTANT_SIDECAR) return env.PRODUCTIONASSISTANT_SIDECAR;
  const deploymentRoot = parseDeploymentRoot(argv, env);
  if (deploymentRoot) return path.join(deploymentRoot, 'ProductionAssistant.Sidecar.exe');
  return path.resolve(baseDir, '..', 'ProductionAssistant.Sidecar', 'bin', 'x64', 'Release', 'net8.0-windows10.0.19041.0', 'ProductionAssistant.Sidecar.exe');
}

function resolveDistRoot(baseDir, env, argv = []) {
  if (env.PRODUCTIONASSISTANT_DIST) return env.PRODUCTIONASSISTANT_DIST;
  const deploymentRoot = parseDeploymentRoot(argv, env);
  if (deploymentRoot) return path.join(deploymentRoot, 'Assets', 'Prototype');
  return path.resolve(baseDir, '..', 'ProductionAssistant.Web', 'dist');
}

function resolveUserDataDir(env, environment) {
  if (!env.LOCALAPPDATA) throw new Error('缺少 LOCALAPPDATA');
  return path.join(env.LOCALAPPDATA, 'ProductionAssistant', 'Electron', environment);
}

module.exports = { parseEnvironment, parseDeploymentRoot, resolveSidecarPath, resolveDistRoot, resolveUserDataDir };
