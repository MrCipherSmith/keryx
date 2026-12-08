import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import i18n from '../src/i18n';
import commonEn from '../src/i18n/common.en';
import commonRu from '../src/i18n/common.ru';
import { App, queryClient } from '../src/app/App';
import { dataAccessStatements } from '../src/app/data-access';
import { resetClient, setAuthLossHandler } from '../src/api/client';
import { navigate } from '../src/app/navigation';
import { useDraftStore } from '../src/state/drafts';

const principal = { id: 'human:operator', kind: 'human', role: 'operator' };
const project = { id: 'p1', name: 'Statement project', description: '', version: 1, createdAt: '2026-10-29T00:00:00.000Z', updatedAt: '2026-10-29T00:00:00.000Z' };
const reply = (value: unknown, status = 200) => Response.json(value, { status });
/** The Hub as the page sees it: a signed-in operator and the given projects; every other read is refused as not found. */
const serve = (projects: unknown[]) =>
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) =>
    String(input).endsWith('/session') ? reply({ principal }) : String(input).endsWith('/projects') ? reply({ projects }) : reply({ error: { code: 'not-found', message: 'Not stubbed' } }, 404),
  );
const openStatement = async () => {
  const trigger = await screen.findByRole('button', { name: commonEn.dataAccess.open });
  fireEvent.click(trigger);
  return { trigger, dialog: screen.getByRole('dialog', { name: commonEn.dataAccess.title }) };
};
const catalogs = { en: commonEn.dataAccess, ru: commonRu.dataAccess } as const;

beforeEach(async () => {
  vi.restoreAllMocks();
  setAuthLossHandler(() => undefined);
  resetClient();
  queryClient.clear();
  useDraftStore.getState().clearAll();
  navigate({ projectId: null, tab: 'overview' }, true);
  serve([]);
  await act(() => i18n.changeLanguage('en'));
});

describe('data access statement in the signed-in shell', () => {
  for (const language of ['en', 'ru'] as const)
    test(`opens and closes with focus handling in ${language}`, async () => {
      await act(() => i18n.changeLanguage(language));
      const text = catalogs[language];
      render(<App />);
      const trigger = await screen.findByRole('button', { name: text.open });
      expect(trigger).toHaveAttribute('aria-expanded', 'false');
      fireEvent.click(trigger);
      const dialog = screen.getByRole('dialog', { name: text.title });
      expect(trigger).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getByRole('heading', { name: text.title })).toHaveFocus();
      expect(dialog).toHaveTextContent(text.lead);
      for (const key of dataAccessStatements) expect(dialog).toHaveTextContent(text.statements[key]);
      expect(dialog.querySelectorAll('li')).toHaveLength(dataAccessStatements.length);
      fireEvent.keyDown(dialog, { key: 'Escape' });
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(trigger).toHaveFocus();
      fireEvent.click(trigger);
      fireEvent.click(screen.getByRole('button', { name: text.close }));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(trigger).toHaveFocus();
    });

  test('states who can read, names the server operator, and follows a locale switch while open', async () => {
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Who can read session data' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('operator or reviewer role');
    expect(dialog).toHaveTextContent('Whoever runs the Hub server');
    expect(dialog).toHaveTextContent('listed under “Sessions”');
    expect(dialog).toHaveTextContent('database and backups');
    await act(() => i18n.changeLanguage('ru'));
    await waitFor(() => expect(screen.getByRole('dialog')).toHaveTextContent('Тот, кто запускает сервер Hub'));
    expect(screen.getByRole('dialog')).toHaveTextContent('из раздела «Сессии»');
    expect(screen.getByRole('dialog')).toHaveTextContent('подтверждения');
    expect(screen.getByRole('dialog')).not.toHaveTextContent('одобрен');
    expect(screen.getByRole('dialog')).toHaveAccessibleName('Кто может читать данные сессий');
    await act(() => i18n.changeLanguage('en'));
  });

  for (const language of ['en', 'ru'] as const)
    test(`states who can read synced session history in ${language}`, async () => {
      await act(() => i18n.changeLanguage(language));
      const text = catalogs[language].statements;
      // The same keys in both languages, and no sentence without a key.
      expect(Object.keys(commonEn.dataAccess.statements).sort()).toEqual([...dataAccessStatements].sort());
      expect(Object.keys(commonRu.dataAccess.statements).sort()).toEqual([...dataAccessStatements].sort());
      expect(dataAccessStatements).toEqual(expect.arrayContaining(['syncedStored', 'syncedPrivate', 'syncedProject', 'syncedHost']));
      render(<App />);
      const trigger = await screen.findByRole('button', { name: catalogs[language].open });
      fireEvent.click(trigger);
      const dialog = screen.getByRole('dialog', { name: catalogs[language].title });
      for (const key of ['syncedStored', 'syncedPrivate', 'syncedProject', 'syncedHost'] as const) {
        expect(text[key]).toBeTruthy();
        expect(dialog).toHaveTextContent(text[key]);
      }
    });

  test('the synced history sentences say what is stored, who reads private and project sessions, and the host', () => {
    const en = commonEn.dataAccess;
    expect(en.lead).toContain('session library');
    expect(en.statements.syncedStored).toMatch(/without .*encryption/);
    expect(en.statements.syncedPrivate).toMatch(/only (by )?its owner|only the owner/);
    expect(en.statements.syncedProject).toMatch(/shared access token/);
    expect(en.statements.syncedProject).toMatch(/agent/);
    expect(en.statements.syncedHost).toMatch(/Whoever runs the Hub/);
    // The agents sentence stays true: no read of Sessions or running shells, a read of a project-visible stored session.
    expect(en.statements.agents).toMatch(/cannot read/);
    expect(en.statements.agents).toMatch(/visible to the project/);
    const ru = commonRu.dataAccess;
    expect(ru.lead).toContain('библиотек');
    expect(ru.statements.syncedStored).toMatch(/шифрован/);
    expect(ru.statements.syncedPrivate).toMatch(/только владелец/);
    expect(ru.statements.syncedProject).toMatch(/общий токен доступа/);
    expect(ru.statements.syncedProject).toMatch(/агент/);
    expect(ru.statements.syncedHost).toMatch(/Тот, кто запускает сервер Hub/);
    expect(ru.statements.agents).toMatch(/видимую проекту/);
  });

  for (const language of ['en', 'ru'] as const)
    test(`states what a notification carries, who relays it and what the Hub keeps in ${language}`, async () => {
      await act(() => i18n.changeLanguage(language));
      expect(dataAccessStatements).toContain('notifications');
      const sentence = (catalogs[language].statements as Record<string, string>).notifications;
      expect(sentence).toBeTruthy();
      render(<App />);
      fireEvent.click(await screen.findByRole('button', { name: catalogs[language].open }));
      const dialog = screen.getByRole('dialog', { name: catalogs[language].title });
      expect(dialog).toHaveTextContent(sentence!);
      // The panel's lead names notifications, so the sentence is not out of place under it.
      expect(catalogs[language].lead).toMatch(language === 'en' ? /notifications/ : /уведомлени/);
      const facts = language === 'en'
        ? [/only the kind of event and the identifiers of the project and the session/, /never a title or any content/, /encrypted for that device/, /push service of the browser.s vendor/, /when and to which device/, /keeps the device.s push address until/]
        : [/только вид события и идентификаторы проекта и сессии/, /ни заголовка, ни содержимого/, /зашифровано для этого устройства/, /производителя браузера/, /когда и на какое устройство/, /хранит адрес устройства .* пока/];
      for (const fact of facts) expect(sentence).toMatch(fact);
    });

  test('is reachable from the Hub-wide machines screen, with no project selected', async () => {
    navigate({ projectId: null, tab: 'machines' }, true);
    render(<App />);
    const { dialog } = await openStatement();
    expect(dialog).toHaveTextContent(commonEn.dataAccess.statements.readers);
    expect(screen.queryByTitle(project.name)).not.toBeInTheDocument();
  });

  test('is reachable from a screen of a project', async () => {
    serve([project]);
    navigate({ projectId: project.id, tab: 'documents' }, true);
    render(<App />);
    // The screen is the project's: its name is the header crumb, it is the current project of the navigation, and Documents is the current page.
    const named = await screen.findAllByTitle(project.name);
    expect(named.some((element) => element.closest('.workspace-breadcrumb'))).toBe(true);
    expect(named.find((element) => element.closest('.sidebar-projects'))).toHaveAttribute('aria-current', 'true');
    expect(screen.getByRole('button', { name: commonEn.nav.documents })).toHaveAttribute('aria-current', 'page');
    const { dialog } = await openStatement();
    expect(dialog).toHaveTextContent(commonEn.dataAccess.statements.readers);
  });

  test('closes when focus moves to another control, and leaves the focus there', async () => {
    render(<App />);
    const { trigger } = await openStatement();
    const elsewhere = screen.getByRole('button', { name: commonEn.refresh });
    act(() => elsewhere.focus());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(elsewhere).toHaveFocus();
  });

  test('closes when focus first went to the page and then arrives at another control', async () => {
    render(<App />);
    const { dialog } = await openStatement();
    // A click on a sentence leaves no focused element: the panel stays, and nothing inside it holds the focus any more.
    act(() => (document.activeElement as HTMLElement).blur());
    expect(document.body).toHaveFocus();
    expect(dialog).toBeInTheDocument();
    const elsewhere = screen.getByRole('button', { name: commonEn.refresh });
    act(() => elsewhere.focus());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(elsewhere).toHaveFocus();
  });

  test('stays open while focus moves between its own controls', async () => {
    render(<App />);
    const { dialog } = await openStatement();
    act(() => screen.getByRole('button', { name: commonEn.dataAccess.close }).focus());
    expect(dialog).toBeInTheDocument();
  });

  test('Escape closes it when focus is outside it, and returns focus to its control', async () => {
    render(<App />);
    const { trigger, dialog } = await openStatement();
    // A click on plain text leaves the focus on the page itself: nothing in the panel has it, and the panel stays open.
    act(() => (document.activeElement as HTMLElement).blur());
    expect(document.body).toHaveFocus();
    expect(dialog).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: 'Enter' });
    expect(dialog).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    // Closed, it no longer listens: Escape elsewhere does not pull the focus back.
    const elsewhere = screen.getByRole('button', { name: commonEn.refresh });
    act(() => elsewhere.focus());
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(elsewhere).toHaveFocus();
  });

  test('a press outside closes it and a press inside does not', async () => {
    render(<App />);
    const { trigger, dialog } = await openStatement();
    fireEvent.pointerDown(within(dialog).getByText(commonEn.dataAccess.lead));
    expect(dialog).toBeInTheDocument();
    fireEvent.pointerDown(document.getElementById('main-content')!);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });
});
