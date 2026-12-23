import { describe, expect, it } from 'vitest';
import {
  isEditableTarget,
  matchChordView,
  matchPanelChord,
  PANEL_SHORTCUT_KEYS,
  SHORTCUT_GROUPS,
  VIEW_SHORTCUT_KEYS,
  viewShortcutHint
} from './shortcuts';

describe('shortcuts', () => {
  it('六个视图各自对应单键', () => {
    expect(VIEW_SHORTCUT_KEYS).toEqual({
      main: 'm',
      worktrees: 'w',
      bots: 'b',
      timeline: 't',
      workflows: 'f',
      ecosystem: 'e'
    });
  });

  it('matchChordView 大小写不敏感并拒绝未知或空值', () => {
    expect(matchChordView('m')).toBe('main');
    expect(matchChordView('W')).toBe('worktrees');
    expect(matchChordView('B')).toBe('bots');
    expect(matchChordView('t')).toBe('timeline');
    expect(matchChordView('F')).toBe('workflows');
    expect(matchChordView('e')).toBe('ecosystem');
    for (const key of ['', ' ', 'g', 'x', 'mm', 'main', '1']) {
      expect(matchChordView(key)).toBeNull();
    }
  });

  it('PANEL_SHORTCUT_KEYS 定义面板快捷键', () => {
    expect(PANEL_SHORTCUT_KEYS).toEqual({ needsyou: 'n', external: 'x' });
  });

  it('matchPanelChord 大小写不敏感、去除空白并拒绝视图键或未知值', () => {
    expect(matchPanelChord('n')).toBe('needsyou');
    expect(matchPanelChord('N')).toBe('needsyou');
    expect(matchPanelChord(' n ')).toBe('needsyou');
    expect(matchPanelChord('x')).toBe('external');
    expect(matchPanelChord('X')).toBe('external');
    expect(matchPanelChord(' X ')).toBe('external');
    for (const key of ['w', 'm', 'b', 't', 'f', 'e', '', ' ', 'nn', 'xx', 'g']) {
      expect(matchPanelChord(key)).toBeNull();
    }
    expect(matchPanelChord(null as unknown as string)).toBeNull();
    expect(matchPanelChord(undefined as unknown as string)).toBeNull();
  });

  it('isEditableTarget 识别输入控件、contentEditable 与 role=textbox', () => {
    const input = document.createElement('input');
    const textarea = document.createElement('textarea');
    const select = document.createElement('select');
    const editable = document.createElement('div');
    editable.setAttribute('contenteditable', 'true');
    const editableEmpty = document.createElement('div');
    editableEmpty.setAttribute('contenteditable', '');
    const notEditable = document.createElement('div');
    notEditable.setAttribute('contenteditable', 'false');
    const div = document.createElement('div');
    const button = document.createElement('button');
    const textbox = document.createElement('div');
    textbox.setAttribute('role', 'textbox');

    expect(isEditableTarget(input)).toBe(true);
    expect(isEditableTarget(textarea)).toBe(true);
    expect(isEditableTarget(select)).toBe(true);
    expect(isEditableTarget(editable)).toBe(true);
    expect(isEditableTarget(editableEmpty)).toBe(true);
    expect(isEditableTarget(textbox)).toBe(true);
    expect(isEditableTarget(notEditable)).toBe(false);
    expect(isEditableTarget(div)).toBe(false);
    expect(isEditableTarget(button)).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
    expect(isEditableTarget(window)).toBe(false);
  });

  it('viewShortcutHint 返回 g 然后快捷键', () => {
    expect(viewShortcutHint('main')).toBe('g 然后 m');
    expect(viewShortcutHint('worktrees')).toBe('g 然后 w');
    expect(viewShortcutHint('bots')).toBe('g 然后 b');
    expect(viewShortcutHint('timeline')).toBe('g 然后 t');
    expect(viewShortcutHint('workflows')).toBe('g 然后 f');
    expect(viewShortcutHint('ecosystem')).toBe('g 然后 e');
  });

  it('SHORTCUT_GROUPS 每组有行且 keys/label 非空', () => {
    expect(SHORTCUT_GROUPS.map((group) => group.title)).toEqual([
      '导航',
      '列表',
      '面板',
      '全局',
      '输入'
    ]);
    for (const group of SHORTCUT_GROUPS) {
      expect(group.title.trim().length).toBeGreaterThan(0);
      expect(group.rows.length).toBeGreaterThan(0);
      for (const row of group.rows) {
        expect(row.keys.length).toBeGreaterThan(0);
        expect(row.keys.every((key) => key.trim().length > 0)).toBe(true);
        expect(row.label.trim().length).toBeGreaterThan(0);
      }
    }
  });

  it('SHORTCUT_GROUPS 包含列表分组 J/K/Home/End', () => {
    const list = SHORTCUT_GROUPS.find((group) => group.title === '列表');
    expect(list?.rows.map((row) => row.keys)).toEqual([['J'], ['K'], ['Home'], ['End']]);
    expect(list?.rows.map((row) => row.label)).toEqual([
      '下一项（Needs You 收件箱 / 工作树看板）',
      '上一项（Needs You 收件箱 / 工作树看板）',
      '第一项',
      '最后一项'
    ]);
    for (const keyword of ['下一项', '上一项', '第一项', '最后一项']) {
      expect(list?.rows.some((row) => row.label.includes(keyword))).toBe(true);
    }
  });

  it('SHORTCUT_GROUPS 包含面板分组 G N / G X', () => {
    const panel = SHORTCUT_GROUPS.find((group) => group.title === '面板');
    expect(panel?.rows.map((row) => row.keys)).toEqual([
      ['G', 'N'],
      ['G', 'X']
    ]);
    expect(panel?.rows).toHaveLength(2);
    expect(panel?.rows[0].label).toContain('需要你处理');
    expect(panel?.rows[1].label).toContain('外部 Agent');
  });

  it('SHORTCUT_GROUPS 覆盖六个视图与关键按键', () => {
    const navigation = SHORTCUT_GROUPS.find((group) => group.title === '导航');
    expect(navigation?.rows.map((row) => row.label)).toEqual([
      '主会话',
      '工作树',
      'AI 同事',
      '协作时间线',
      '流程与自动化',
      '生态中心'
    ]);
    expect(navigation?.rows.map((row) => row.keys)).toEqual([
      ['G', 'M'],
      ['G', 'W'],
      ['G', 'B'],
      ['G', 'T'],
      ['G', 'F'],
      ['G', 'E']
    ]);

    const allKeys = SHORTCUT_GROUPS.flatMap((group) => group.rows.flatMap((row) => row.keys));
    for (const key of ['⌘K', '?', 'Esc', 'Enter', 'Shift', '⌘S']) {
      expect(allKeys).toContain(key);
    }

    const allLabels = SHORTCUT_GROUPS.flatMap((group) => group.rows.map((row) => row.label));
    expect(allLabels.some((label) => label.includes('发送'))).toBe(true);
    expect(allLabels.some((label) => label.includes('换行'))).toBe(true);
    expect(allLabels.some((label) => label.includes('关闭浮层'))).toBe(true);
  });
});
