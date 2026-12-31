import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DatabaseFillJobDetail } from '../../../lib/types';
const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('../../../bridge/index', () => ({ invoke }));
import { LocalDataProvider } from '../../../app/LocalData';
import { NotionFillWorkbench } from './NotionFillPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement;
let root: Root;
let job: DatabaseFillJobDetail;
const back = vi.fn(), changed = vi.fn(), openSettings = vi.fn();

const button = (text: string, scope: ParentNode = document) =>
  [...scope.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.trim() === text)!;
const click = async (text: string, scope: ParentNode = document) => { await act(async () => button(text, scope).click()); };
const calls = (operation: string) => invoke.mock.calls.filter(call => call[0] === operation);

async function setInput(label: string, value: string) {
  const labelEl = [...document.querySelectorAll('label')].find(el => el.textContent?.trim() === label)!;
  const input = document.getElementById(labelEl.getAttribute('for')!) as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  job = {
    id: 'fill-1',
    name: '原材料入库自动填报',
    runTime: '00:00',
    sourcePageUrl: 'https://example.test/inbound',
    username: 'tester',
    passwordConfigured: true,
    notionConfigured: true,
    targetDataSourceName: '原材料入库数据库',
    validated: false,
    isEnabled: false,
    schedulingAvailable: true,
    schedule: '每天 00:00 · 填报前一天',
    schedulerInstalled: false,
    schedulerMessage: '',
    runs: [],
  };
  invoke.mockReset().mockImplementation(async (operation: string, payload: any) => {
    if (operation === 'notionFill.get') return { ...job };
    if (operation === 'notionFill.runs') return { runs: [] };
    if (operation === 'notionFill.save') {
      const invalidated = payload.name !== job.name || payload.sourcePageUrl !== job.sourcePageUrl || payload.username !== job.username || !!payload.password;
      job = { ...job, ...payload, passwordConfigured: true, validated: invalidated ? false : job.validated, isEnabled: invalidated ? false : job.isEnabled };
      return { saved: true, invalidated };
    }
    if (operation === 'automation.setEnabled') {
      job.isEnabled = payload.enabled;
      job.schedulerInstalled = payload.enabled;
      return { enabled: payload.enabled };
    }
    if (operation === 'notionFill.test') job.validated = true;
    if (operation === 'notionFill.test' || operation === 'notionFill.testSource') {
      return {
        succeeded: true,
        businessDate: payload.businessDate,
        plateWeight: 9.425,
        sectionWeight: 3.15,
        totalWeight: 12.575,
        targetRecordExists: false,
        message: '读取成功',
      };
    }
    if (operation === 'notionFill.runNow') return { succeeded: true, created: true, skipped: false, message: '已新增：板材 10 吨，型材 4 吨' };
    throw new Error(`Unexpected operation: ${operation}`);
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

async function mount(overrides: Partial<DatabaseFillJobDetail> = {}) {
  job = { ...job, ...overrides };
  await act(async () => {
    root.render(
      createElement(
        LocalDataProvider,
        null,
        createElement(NotionFillWorkbench, { initial: job, back, changed, openSettings }),
      ),
    );
  });
}

it('loads no source data on entry, date changes or settings saves, and uses the shadcn calendar', async () => {
  await mount();
  expect(calls('notionFill.test')).toHaveLength(0);
  expect(container.querySelector('input[type=date]')).toBeNull();
  expect(container.textContent).toContain('业务日期');
  expect(button('执行本日期').disabled).toBe(true);
  await act(async () => container.querySelector<HTMLButtonElement>('.date-picker-trigger')!.click());
  expect(document.querySelector('[data-slot="calendar"]')).not.toBeNull();
  const day = [...document.querySelectorAll<HTMLButtonElement>('[data-slot="calendar"] button[data-day]')].find(item => item.textContent === '3')!;
  await act(async () => day.click());
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="任务设置"]')!.click());
  await setInput('任务名称', '修改后的任务');
  await click('保存设置');
  expect(calls('notionFill.save')).toHaveLength(1);
  expect(calls('notionFill.test')).toHaveLength(0);
  expect(calls('notionFill.testSource')).toHaveLength(0);
  expect(calls('notionFill.runNow')).toHaveLength(0);
  await click('生成预览');
  expect(calls('notionFill.test')[0][1]).toEqual({ id: job.id, businessDate: expect.stringMatching(/^\d{4}-\d{2}-03$/) });
  expect(container.textContent).toContain('9.425 吨');
  expect(container.textContent).toContain('12.575');
});

it('requires full preview and explicit confirmation; only backend results report actual writes and skips', async () => {
  await mount();
  await click('仅测试 93 读取');
  expect(container.textContent).toContain('尚未检查数据库');
  expect(button('执行本日期').disabled).toBe(true);
  expect(calls('notionFill.test')).toHaveLength(0);
  await click('生成预览');
  await click('执行本日期');
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  expect(calls('notionFill.runNow')).toHaveLength(0);
  await click('取消', document.querySelector('[role="dialog"]')!);
  expect(calls('notionFill.runNow')).toHaveLength(0);
  await click('执行本日期');
  await click('确认执行');
  expect(calls('notionFill.runNow')[0][1]).toEqual({ id: job.id, businessDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
  expect(container.textContent).toContain('板材 10 吨');
  expect(container.textContent).toContain('9.425 吨');
  invoke.mockImplementationOnce(async () => ({ succeeded: true, created: false, skipped: true, message: '日期已存在，跳过新增' }));
  await click('验证查重');
  await click('确认执行');
  expect(container.textContent).toContain('已跳过');
  expect(calls('notionFill.save')).toHaveLength(0);
});

it('invalidates old previews after a date change or failed read, while zero remains a valid value', async () => {
  await mount();
  await click('生成预览');
  await click('昨天');
  expect(button('执行本日期').disabled).toBe(true);
  invoke.mockImplementationOnce(async () => ({ succeeded: true, businessDate: '2026-09-02', plateWeight: 0, sectionWeight: 0, totalWeight: 0, targetRecordExists: false }));
  await click('生成预览');
  expect(container.textContent).toContain('0.000');
  expect(button('执行本日期').disabled).toBe(false);
  invoke.mockRejectedValueOnce(new Error('Notion 该日期存在多条记录'));
  await click('生成预览');
  expect(container.textContent).toContain('多条记录');
  expect(button('执行本日期').disabled).toBe(true);
  expect(container.textContent).toContain('0.000 吨');
  expect(container.textContent).toContain('更新失败，保留上次结果');
});

it('serializes operations, locks date and settings while reading, and ignores results after unmount', async () => {
  await mount();
  let resolve!: (value: unknown) => void;
  invoke.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  await click('生成预览');
  await click('处理中…');
  expect(calls('notionFill.test')).toHaveLength(1);
  expect(container.querySelector<HTMLButtonElement>('[aria-label="任务设置"]')!.disabled).toBe(true);
  expect(container.querySelector<HTMLButtonElement>('.date-picker-trigger')!.disabled).toBe(true);
  await act(async () => root.unmount());
  await act(async () => resolve({ succeeded: true, businessDate: '2026-09-02', plateWeight: 1, sectionWeight: 2, totalWeight: 3 }));
  expect(calls('notionFill.runs')).toHaveLength(0);
});

it('preserves saved credentials on blank password and resets scheduling only when configuration actually changes', async () => {
  await mount({ validated: true, isEnabled: true, schedulerInstalled: true });
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="任务设置"]')!.click());
  await setInput('任务名称', '取消的名称');
  await click('取消');
  expect(calls('notionFill.save')).toHaveLength(0);
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="任务设置"]')!.click());
  await click('保存设置');
  expect(calls('notionFill.save')).toHaveLength(0);
  expect(calls('automation.setEnabled')).toHaveLength(0);
  await click('生成预览');
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="任务设置"]')!.click());
  await setInput('用户名', 'new-user');
  await click('保存设置');
  expect(calls('notionFill.save')[0][1]).toEqual({ id: job.id, name: job.name, sourcePageUrl: job.sourcePageUrl, username: 'new-user', password: '', runTime: '00:00' });
  expect(container.textContent).toContain('未启用');
  expect(button('执行本日期').disabled).toBe(true);
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="任务设置"]')!.click());
  await act(async () => document.querySelector<HTMLButtonElement>('[role="switch"][aria-label="定时入库"]')!.click());
  expect(document.querySelector<HTMLButtonElement>('[role="switch"][aria-label="定时入库"]')!.getAttribute('aria-checked')).toBe('false');
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('请先保存配置');
});

it('enables through the task handler after validation, and reports rejected enablement without success', async () => {
  await mount();
  await click('生成预览');
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="任务设置"]')!.click());
  await act(async () => document.querySelector<HTMLButtonElement>('[role="switch"][aria-label="定时入库"]')!.click());
  await click('保存设置');
  expect(calls('automation.setEnabled')[0][1]).toEqual({ id: job.id, taskType: 'notion_fill', enabled: true });
  expect(calls('notionFill.save')).toHaveLength(0);
  expect(container.textContent).toContain('已启用');
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="任务设置"]')!.click());
  await act(async () => document.querySelector<HTMLButtonElement>('[role="switch"][aria-label="定时入库"]')!.click());
  await click('保存设置');
  expect(container.textContent).toContain('未启用');
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="任务设置"]')!.click());
  await act(async () => document.querySelector<HTMLButtonElement>('[role="switch"][aria-label="定时入库"]')!.click());
  invoke.mockImplementationOnce(async () => ({ enabled: false, message: '目标数据库未配置' }));
  await click('保存设置');
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('目标数据库未配置');
  expect(container.textContent).toContain('未启用');
});

it('keeps Development preview and manual execution available while disabling only scheduling', async () => {
  await mount({ schedulingAvailable: false });
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="任务设置"]')!.click());
  expect(document.querySelector<HTMLButtonElement>('[role="switch"][aria-label="定时入库"]')!.disabled).toBe(true);
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('当前运行环境');
  await click('取消');
  await click('生成预览');
  await click('执行本日期');
  await click('确认执行');
  expect(calls('notionFill.runNow')).toHaveLength(1);
  expect(calls('automation.setEnabled')).toHaveLength(0);
});

it('refreshes connection status through system settings without querying source data', async () => {
  await mount({ notionConfigured: false });
  expect(button('生成预览').disabled).toBe(true);
  expect(button('仅测试 93 读取').disabled).toBe(false);
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="任务设置"]')!.click());
  await click('打开系统设置');
  expect(openSettings).toHaveBeenCalledOnce();
  job.notionConfigured = true;
  await act(async () => window.dispatchEvent(new Event('production-settings-updated')));
  expect(button('生成预览').disabled).toBe(false);
  expect(calls('notionFill.test')).toHaveLength(0);
  expect(calls('notionFill.testSource')).toHaveLength(0);
});

it('leaves configuration and preview intact on save failure; execution failure blocks stale retries', async () => {
  await mount();
  await click('生成预览');
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="任务设置"]')!.click());
  await setInput('任务名称', '新名称');
  invoke.mockRejectedValueOnce(new Error('保存失败'));
  await click('保存设置');
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('保存失败');
  expect(container.querySelector('h1')?.textContent).toBe('原材料入库自动填报');
  await click('取消');
  await click('执行本日期');
  invoke.mockRejectedValueOnce(new Error('Teable 写入失败'));
  await click('确认执行');
  expect(container.textContent).toContain('Teable 写入失败');
  expect(button('执行本日期').disabled).toBe(true);
});

it('loads real history on disclosure and keeps failure details visible', async () => {
  await mount();
  invoke.mockImplementation(async () => ({ runs: [{ id: 'run', source: 'manual', status: 'failed', time: '2026-09-08 09:00:00', businessDate: '2026-09-07', plateWeight: 0, sectionWeight: 0, error: '93 登录失败', message: '' }] }));
  await act(async () => {
    const runs = container.querySelector<HTMLDetailsElement>('details')!;
    runs.open = true;
    runs.dispatchEvent(new Event('toggle'));
  });
  expect(container.textContent).toContain('93 登录失败');
  expect(container.textContent).not.toContain('0.000');
});

it('saves and reopens a custom time without disabling a validated task or fetching data', async () => {
  await mount({ validated: true, isEnabled: true, schedulerInstalled: true });
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="任务设置"]')!.click());
  await setInput('每天执行时间', '08:35');
  await click('保存设置');
  expect(calls('notionFill.save')[0][1]).toMatchObject({ runTime: '08:35' });
  expect(calls('automation.setEnabled')).toHaveLength(0);
  expect(container.textContent).toContain('已启用');
  expect(calls('notionFill.test')).toHaveLength(0);
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="任务设置"]')!.click());
  const timeInput = () => document.querySelector<HTMLInputElement>('input[type="time"]')!;
  expect(timeInput().value).toBe('08:35');
  await setInput('每天执行时间', '10:20');
  await click('取消');
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="任务设置"]')!.click());
  expect(timeInput().value).toBe('08:35');
  await setInput('每天执行时间', '');
  await click('保存设置');
  expect(calls('notionFill.save')).toHaveLength(1);
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('有效的执行时间');
});
