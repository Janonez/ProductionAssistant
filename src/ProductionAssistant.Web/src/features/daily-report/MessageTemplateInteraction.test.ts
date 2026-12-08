import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('../../bridge/index', () => ({ invoke }));
import { LocalDataProvider } from '../../app/LocalData';
import { MessageTemplatePage } from './MessageTemplatePage';
import { clearDailyFieldCache } from './dailyFieldCache';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  clearDailyFieldCache();
  invoke.mockReset();
  invoke.mockImplementation((operation: string) => {
    if (operation === 'daily.get') {
      return Promise.resolve({
        id: 'job',
        name: '日报',
        sendTime: '17:30',
        fields: [],
        sources: [],
        draftTemplate: '消息',
        draftTemplateDocument: '',
        validated: false,
        isEnabled: false,
        notificationConfigured: true,
        notificationConnected: false,
      });
    }
    if (operation === 'daily.preview') return Promise.resolve({ succeeded: true, text: '预览结果', fieldValues: {} });
    if (operation === 'daily.getProperties') return Promise.resolve({ metrics: [] });
    return Promise.resolve({ succeeded: true, saved: true });
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
});

async function mount() {
  await act(async () => {
    root.render(
      createElement(
        LocalDataProvider,
        null,
        createElement(MessageTemplatePage, { id: 'job', back: () => {}, changed: () => {} }),
      ),
    );
  });
}

const calls = (operation: string) => invoke.mock.calls.filter(call => call[0] === operation);
const button = (text: string) => [...container.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.trim() === text)!;

it('does not preview on entry, save, content edits or date changes; only the preview button fetches', async () => {
  await mount();
  expect(calls('daily.preview')).toHaveLength(0);
  const editor = container.querySelector<HTMLElement>('[data-template-editor]')!;
  editor.textContent = '修改后的消息';
  await act(async () => {
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(400);
  });
  expect(calls('daily.saveTemplate')).toHaveLength(1);
  expect(calls('daily.preview')).toHaveLength(0);
  await act(async () => button('保存').click());
  await act(async () => container.querySelector<HTMLButtonElement>('.date-picker-trigger')!.click());
  const day = [...document.querySelectorAll<HTMLButtonElement>('[data-slot="calendar"] button[data-day]')].find(item => item.textContent === '6')!;
  await act(async () => day.click());
  expect(calls('daily.preview')).toHaveLength(0);
  await act(async () => button('生成预览').click());
  expect(calls('daily.preview')).toHaveLength(1);
  await act(async () => button('生成预览').click());
  expect(calls('daily.preview')).toHaveLength(2);
});

it('renders the shadcn calendar popover and selecting a date does not query', async () => {
  await mount();
  expect(container.querySelector('input[type=date]')).toBeNull();
  await act(async () => container.querySelector<HTMLButtonElement>('.date-picker-trigger')!.click());
  expect(document.querySelector('[data-slot="calendar"]')).not.toBeNull();
  const day = [...document.querySelectorAll<HTMLButtonElement>('[data-slot="calendar"] button[data-day]')].find(item => item.textContent === '15')!;
  await act(async () => day.click());
  expect(document.querySelector('[data-slot="calendar"]')).toBeNull();
  expect(calls('daily.preview')).toHaveLength(0);
});

it('can send today and test independently before any preview, test success or task enablement', async () => {
  await mount();
  const today = button('发送今日消息');
  const test = button('测试发送');
  expect(today.disabled).toBe(false);
  expect(test.disabled).toBe(false);
  await act(async () => today.click());
  expect(calls('daily.sendToday')[0][1]).toEqual({ id: 'job' });
  await act(async () => test.click());
  expect(calls('daily.test')[0][1]).toEqual({ id: 'job', businessDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
  expect(calls('daily.preview')).toHaveLength(0);
  expect(calls('automation.setEnabled')).toHaveLength(0);
});
