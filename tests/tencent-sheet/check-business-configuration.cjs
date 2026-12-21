'use strict';
const assert = require('node:assert/strict');

// Real React dist with the existing localhost Bridge fixture. Position recording uses the Bridge fixture.
module.exports = async function checkBusinessConfiguration(page) {
  const workbench = page.getByRole('region', { name: '集团填报工作台', exact: true });
  await workbench.getByRole('tab', { name: '配置', exact: true }).click();
  const settings = page.locator('[aria-label="集团填报设置"]');
  const business = settings.locator('[aria-labelledby="business-configuration-title"]');
  const rows = business.locator('[aria-label="业务列表"] > [data-slot=item]');
  const addDialog = page.getByRole('dialog', { name: '添加业务', exact: true });
  const editDialog = page.getByRole('dialog', { name: '编辑业务', exact: true });
  const recordDialog = page.getByRole('dialog', { name: '录制填写位置', exact: true });
  const previewConfirmDialog = page.getByRole('dialog', { name: '核对填报位置', exact: true });

  await settings.getByRole('heading', { name: '执行规则', exact: true }).waitFor();
  assert.equal(await settings.locator('nav').count(), 0);
  assert.deepEqual(await settings.locator('h2').allTextContents(), ['目标文档', '业务', '执行规则']);
  assert.equal(await settings.locator('[data-slot=separator]').count(), 0);

  const addButton = business.getByRole('button', { name: '添加业务', exact: true });
  assert.equal(await addButton.isDisabled(), true);
  await business.getByText('连接文档后方可添加业务', { exact: true }).waitFor();

  await page.evaluate(() => { window.verifyGroupConnection = true; });
  const operationsOutsideConfiguration = () => page.evaluate(() => window.operations.filter(operation =>
    !operation.startsWith('groupSubmission.') &&
    !operation.startsWith('tencentSheet.position') &&
    operation !== 'tencentSheet.getConnectionSummary' &&
    operation !== 'settings.open' &&
    operation !== 'settings.tencentSessionStatus'));
  const operationsBeforeCheck = await operationsOutsideConfiguration();
  await settings.getByRole('button', { name: '连接', exact: true }).click();
  await settings.locator('[data-connection-state=connected]').waitFor();
  assert.equal(await settings.getByText('检查填写位置权限', { exact: true }).count(), 0);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const operationsAfterCheck = await operationsOutsideConfiguration();
  assert.deepEqual(operationsAfterCheck, operationsBeforeCheck.concat('settings.tencentSessionVerify'), 'window focus does not repeat link detection');
  assert.equal(await addButton.isEnabled(), true);

  const empty = business.getByRole('button', { name: /尚无业务/ });
  assert.equal(await empty.getByRole('button').count(), 0);
  await empty.click();
  await addDialog.waitFor();
  assert.equal(await addDialog.getByRole('button', { name: '添加并录制位置', exact: true }).isDisabled(), true);

  // Batch check source in table -> field cascading UI, verify pure field name, and cancel without saving
  await addDialog.getByRole('combobox', { name: '选择数据表', exact: true }).waitFor();
  await addDialog.getByRole('checkbox', { name: '运行时长', exact: true }).click();
  assert.equal(await addDialog.getByRole('textbox', { name: '运行时长 业务名称', exact: true }).inputValue(), '运行时长');
  await addDialog.getByRole('button', { name: '关闭', exact: true }).click();
  await addDialog.waitFor({ state: 'hidden' });
  assert.equal(await rows.count(), 0);

  // Batch add and immediately record
  await addButton.click();
  await addDialog.waitFor();
  await addDialog.getByRole('checkbox', { name: '运行时长', exact: true }).click();
  await addDialog.getByRole('checkbox', { name: '入库量', exact: true }).click();
  await addDialog.getByRole('textbox', { name: '入库量 业务名称', exact: true }).fill('自定义入库');
  await addDialog.getByRole('button', { name: '添加并录制位置', exact: true }).click();

  // Wait for recording flow to finish into preview confirmation
  await previewConfirmDialog.waitFor();
  await previewConfirmDialog.getByText(/跨月已验证/).first().waitFor();
  await previewConfirmDialog.getByText('F9 → AJ9 · 逐列相邻 · 1月1日 – 1月31日（31/31 天）', { exact: false }).first().waitFor();
  await previewConfirmDialog.getByRole('button', { name: '确认保存', exact: true }).click();
  await previewConfirmDialog.waitFor({ state: 'hidden' });

  assert.equal(await rows.count(), 2);
  await business.getByText('2 / 2 已定位', { exact: true }).waitFor();
  // Confirm save writes position.verification directly and renders the unified 2-column row with no second shell
  assert.equal(await business.getByRole('button', { name: '收起核对', exact: true }).count(), 0);
  assert.equal(await business.locator('[data-slot=preview-permission-summary]').count(), 0);
  assert.equal(await business.locator('[aria-label="业务列表"] [data-slot=item-description]').count(), 0);
  assert.deepEqual(await rows.first().locator('[data-slot=badge]').allTextContents(), ['已核对']);
  await rows.first().locator('[data-slot=position-line]').getByText('设备 / 运行时长', { exact: true }).waitFor();
  await rows.first().locator('[data-slot=position-meta]').getByText('F9 → AJ9 · 逐列相邻', { exact: true }).waitFor();
  assert.equal(await rows.first().getByRole('switch').count(), 0);
  assert.ok(!(await rows.first().textContent()).match(/起|每天|步长|日期轴|按日期找列/));

  // Verify batch management mode (select all, batch delete cancel, exit)
  await business.getByRole('button', { name: '批量管理', exact: true }).click();
  const batchToolbar = business.getByRole('toolbar', { name: '批量管理操作', exact: true });
  await batchToolbar.waitFor();
  await batchToolbar.getByRole('checkbox', { name: '全选业务', exact: true }).click();
  await batchToolbar.getByText('已选 2/2 项', { exact: true }).waitFor();
  await batchToolbar.getByRole('button', { name: '批量删除', exact: true }).click();
  const batchConfirm = page.getByRole('alertdialog', { name: '批量删除业务', exact: true });
  await batchConfirm.waitFor();
  await batchConfirm.getByRole('button', { name: '取消', exact: true }).click();
  await batchConfirm.waitFor({ state: 'hidden' });
  await business.getByRole('button', { name: '完成管理', exact: true }).click();
  await batchToolbar.waitFor({ state: 'hidden' });

  // Verify 核对位置 updates persisted position.verification in place without dialogs or 收起核对 button
  await business.getByRole('button', { name: '核对位置', exact: true }).click();
  await rows.nth(0).locator('[data-slot=position-line]').getByText('设备 / 运行时长', { exact: true }).waitFor();
  await rows.nth(0).locator('[data-slot=position-meta]').getByText('F9 → AJ9 · 逐列相邻', { exact: true }).waitFor();
  await rows.nth(1).locator('[data-slot=position-line]').getByText('设备 / 入库量', { exact: true }).waitFor();
  await rows.nth(1).locator('[data-slot=position-meta]').getByText('F10 → AJ10 · 每隔 1 列', { exact: true }).waitFor();
  assert.equal(await page.getByRole('dialog').count(), 0);
  assert.equal(await business.getByRole('button', { name: '收起核对', exact: true }).count(), 0);

  const connectionItem = settings.locator('#submission-settings-web [data-slot=item][data-variant=outline]');
  assert.equal(await connectionItem.locator('[data-slot=item-media]').count(), 1);
  assert.equal(await connectionItem.locator('[data-slot=item-actions]').count(), 1);
  assert.ok((await connectionItem.boundingBox()).height >= 56);
  assert.equal(await settings.locator('[aria-label="文档名称"]').textContent(), '腾讯文档');

  // Edit via row menu (single-step dialog)
  const firstActions = () => rows.first().getByRole('button', { name: '运行时长更多操作', exact: true });
  await firstActions().click();
  assert.deepEqual(await page.getByRole('menuitem').allTextContents(), ['重新录制位置', '编辑', '删除']);
  await page.getByRole('menuitem', { name: '编辑', exact: true }).click();
  await editDialog.waitFor();
  assert.equal(await editDialog.getByRole('button', { name: '删除业务', exact: true }).count(), 0);
  await editDialog.getByRole('textbox', { name: '业务名称', exact: true }).fill('修改后业务');
  await editDialog.getByRole('button', { name: '保存', exact: true }).click();
  await editDialog.waitFor({ state: 'hidden' });
  assert.ok((await rows.first().textContent()).includes('修改后业务'));
  assert.equal(await page.getByRole('dialog').count(), 0);

  // Test execution rules conflict recovery while businesses exist
  const execution = settings.getByRole('region', { name: '执行规则', exact: true });
  await page.evaluate(() => { window.rejectGroupSave = true; });
  await execution.getByRole('switch', { name: '自动填报', exact: true }).click();
  await execution.getByRole('alert').filter({ hasText: '请刷新后核对你的修改' }).waitFor();
  assert.equal(await execution.getByRole('switch', { name: '自动填报', exact: true }).isChecked(), true);
  await execution.getByRole('button', { name: '刷新配置', exact: true }).click();
  await execution.getByRole('button', { name: '重试保存', exact: true }).click();
  await execution.getByText('已保存', { exact: true }).waitFor();
  await execution.getByText(/下次执行：.*08:45/).waitFor();
  await execution.getByLabel('执行时间', { exact: true }).click();
  await page.getByRole('listbox', { name: '选择小时' }).getByRole('option', { name: '10', exact: true }).click();
  await page.getByRole('listbox', { name: '选择分钟' }).getByRole('option', { name: '15', exact: true }).click();
  await page.keyboard.press('Escape');
  await execution.getByText(/下次执行：.*10:15/).waitFor();
  await execution.getByText('已保存', { exact: true }).waitFor();

  // Delete both businesses and verify empty-business guard
  for (const name of ['修改后业务', '自定义入库']) {
    const rowMenu = business.getByRole('button', { name: `${name}更多操作`, exact: true });
    await rowMenu.click();
    await page.getByRole('menuitem', { name: '删除', exact: true }).click();
    const confirmation = page.getByRole('alertdialog', { name: '删除业务', exact: true });
    await confirmation.waitFor();
    assert.ok((await confirmation.textContent()).includes(name));
    if (name === '修改后业务') {
      await confirmation.getByRole('button', { name: '取消', exact: true }).click();
      await confirmation.waitFor({ state: 'hidden' });
      await rowMenu.click();
      await page.getByRole('menuitem', { name: '删除', exact: true }).click();
      await confirmation.waitFor();
    }
    await confirmation.getByRole('button', { name: '删除业务', exact: true }).click();
    await confirmation.waitFor({ state: 'hidden' });
  }

  assert.equal(await rows.count(), 0);
  await execution.getByText(/下次执行：—/).waitFor();
  await execution.getByText(/没有可填报的业务/).waitFor();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  assert.deepEqual(await operationsOutsideConfiguration(), operationsAfterCheck,
    'configuration saves do not recheck the connection or call business write operations');

  for (const width of [1600, 960, 720, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const layout = await settings.evaluate(element => ({ width: element.getBoundingClientRect().width, overflow: element.scrollWidth > element.clientWidth }));
    const panelWidth = await settings.evaluate(element => element.parentElement.getBoundingClientRect().width);
    assert.equal(layout.width, panelWidth); assert.equal(layout.overflow, false);
    const group = connectionItem;
    assert.equal(await group.evaluate(element => element.scrollWidth > element.clientWidth), false);
  }
  await page.setViewportSize({ width: 1200, height: 900 });
  await workbench.getByRole('tab', { name: '概览', exact: true }).click();
  console.log('PASS: batch add, position recording & preview confirm, standalone preview, single-step edit, conflict recovery, and unchanged document connection');
};
