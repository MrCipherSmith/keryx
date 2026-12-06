import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
const reply = (value: unknown) => Response.json(value);
const catalogs = { en: commonEn.dataAccess, ru: commonRu.dataAccess } as const;

beforeEach(async () => {
  vi.restoreAllMocks();
  setAuthLossHandler(() => undefined);
  resetClient();
  queryClient.clear();
  useDraftStore.getState().clearAll();
  navigate({ projectId: null, tab: 'overview' }, true);
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) =>
    String(input).endsWith('/session') ? reply({ principal }) : String(input).endsWith('/projects') ? reply({ projects: [] }) : reply({}),
  );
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
    await act(() => i18n.changeLanguage('en'));
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Who can read session data' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('operator or reviewer role');
    expect(dialog).toHaveTextContent('Whoever operates the Hub server');
    expect(dialog).toHaveTextContent('database and backups');
    await act(() => i18n.changeLanguage('ru'));
    await waitFor(() => expect(screen.getByRole('dialog')).toHaveTextContent('Тот, кто эксплуатирует сервер Hub'));
    expect(screen.getByRole('dialog')).toHaveAccessibleName('Кто может читать данные сессий');
    await act(() => i18n.changeLanguage('en'));
  });

  test('is reachable from a project screen as well as the overview', async () => {
    await act(() => i18n.changeLanguage('en'));
    navigate({ projectId: null, tab: 'machines' }, true);
    render(<App />);
    expect(await screen.findByRole('button', { name: 'Who can read session data' })).toBeInTheDocument();
  });
});
