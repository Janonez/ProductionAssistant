'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { prepareRuntime } = require('../lib/electron-runtime');
try {
  const result = prepareRuntime(path.join(__dirname, '../node_modules/electron'));
  const larkSdkPkg = path.join(__dirname, '../node_modules/@larksuiteoapi/node-sdk/package.json');
  if (!fs.existsSync(larkSdkPkg)) {
    throw new Error('缺少 @larksuiteoapi/node-sdk 运行依赖，请在 src/ProductionAssistant.Desktop 目录执行 npm ci --ignore-scripts。');
  }
  console.log(`Electron ${result.version} Runtime 已准备（${result.installed ? '官方安装器完成' : '复用现有 Runtime'}）。`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
