import { act,render,screen } from '@testing-library/react';
import { beforeEach,expect,test } from 'vitest';
import { navigate,resetNavigation,tabs,useLocation } from '../src/app/navigation';
function Probe(){const route=useLocation();return <output>{JSON.stringify(route)}</output>;}
beforeEach(resetNavigation);
test('query parameters preserve project/entity and browser navigation updates the view',()=>{render(<Probe/>);act(()=>navigate({projectId:'p1',tab:'flows',flowId:'f1'}));expect(window.location.search).toContain('project=p1');expect(window.location.search).toContain('flow=f1');expect(screen.getByRole('status')).toHaveTextContent('f1');act(()=>{window.history.replaceState({},'','/?project=p2&view=documents&document=d2');window.dispatchEvent(new PopStateEvent('popstate'));});expect(screen.getByRole('status')).toHaveTextContent('p2');expect(screen.getByRole('status')).toHaveTextContent('d2');});
test('changing projects clears the previous selected entity',()=>{act(()=>navigate({projectId:'p1',tab:'flows'}));act(()=>navigate({flowId:'f1'}));act(()=>navigate({projectId:'p2'}));expect(window.location.search).not.toContain('f1');});

test('a connected shell has a shareable URL and browser history restores the selected chat', () => {
  render(<Probe />);
  act(() => navigate({ projectId: 'p1', tab: 'sessions' }));
  const listUrl = window.location.href;
  act(() => navigate({ liveShellId: 'shell-1' }));
  const chatUrl = window.location.href;
  expect(new URL(chatUrl).searchParams.get('shell')).toBe('shell-1');
  expect(screen.getByRole('status')).toHaveTextContent('"liveShellId":"shell-1"');
  for (const url of [listUrl, chatUrl]) {
    act(() => {
      window.history.replaceState({}, '', url);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(screen.getByRole('status').textContent?.includes('liveShellId')).toBe(url === chatUrl);
  }
  act(() => navigate({ sessionId: 'session-1' }));
  expect(window.location.search).toContain('session=session-1');
  expect(window.location.search).not.toContain('shell=');
  act(() => navigate({ projectId: 'p2' }));
  expect(window.location.search).not.toContain('shell=');
});

test('the session library tab follows the live sessions tab', () => {
  expect(tabs.indexOf('library')).toBe(tabs.indexOf('sessions') + 1);
});

test('an open synced session has its own address, restored by browser history, and is never read as a live session', () => {
  render(<Probe />);
  act(() => navigate({ projectId: 'p1', tab: 'library' }));
  const listUrl = window.location.href;
  expect(new URL(listUrl).searchParams.get('view')).toBe('library');
  act(() => navigate({ syncedSessionId: 'hub-session-1' }));
  const openUrl = window.location.href;
  expect(new URL(openUrl).search).toBe('?project=p1&view=library&synced=hub-session-1');
  expect(screen.getByRole('status')).toHaveTextContent('"syncedSessionId":"hub-session-1"');
  expect(screen.getByRole('status')).not.toHaveTextContent('"sessionId"');
  for (const url of [listUrl, openUrl]) {
    act(() => {
      window.history.replaceState({}, '', url);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(screen.getByRole('status')).toHaveTextContent('"tab":"library"');
    expect(screen.getByRole('status').textContent?.includes('syncedSessionId')).toBe(url === openUrl);
  }
});

test('the synced parameter is read only on the library tab of a project, and a live session id is not a stored one', () => {
  render(<Probe />);
  for (const search of ['?project=p1&view=sessions&synced=hub-session-1', '?view=library&synced=hub-session-1', '?project=p1&synced=hub-session-1']) {
    act(() => {
      window.history.replaceState({}, '', '/' + search);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(screen.getByRole('status')).not.toHaveTextContent('syncedSessionId');
  }
  act(() => {
    window.history.replaceState({}, '', '/?project=p1&view=library&session=live-1');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  expect(screen.getByRole('status')).not.toHaveTextContent('syncedSessionId');
  expect(screen.getByRole('status')).toHaveTextContent('"sessionId":"live-1"');
});

test('leaving the library tab or changing the project drops the open synced session', () => {
  act(() => navigate({ projectId: 'p1', tab: 'library', syncedSessionId: 'hub-session-1' }));
  expect(window.location.search).toContain('synced=hub-session-1');
  act(() => navigate({ tab: 'sessions' }));
  expect(window.location.search).not.toContain('synced=');
  act(() => navigate({ tab: 'library' }));
  expect(window.location.search).not.toContain('synced=');
  act(() => navigate({ syncedSessionId: 'hub-session-2' }));
  act(() => navigate({ projectId: 'p2' }));
  expect(window.location.search).toBe('?project=p2&view=library');
  act(() => navigate({ syncedSessionId: 'hub-session-3' }));
  act(() => resetNavigation());
  expect(window.location.search).toBe('');
});

test('a synced session id is never put into the address without a project, even on the library tab', () => {
  expect(window.location.search).toBe('');
  act(() => navigate({ tab: 'library', syncedSessionId: 'hub-session-1' }));
  expect(window.location.search).toBe('?view=library');
});

test('the address a Telegram message carries opens the library view of that stored session', () => {
  render(<Probe />);
  const address = new URL('https://hub.example');
  address.searchParams.set('project', 'p1');
  address.searchParams.set('view', 'library');
  address.searchParams.set('synced', 'hub-session-7');
  act(() => {
    window.history.replaceState({}, '', address.pathname + address.search);
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  expect(address.search).toBe('?project=p1&view=library&synced=hub-session-7');
  expect(JSON.parse(screen.getByRole('status').textContent ?? '{}')).toMatchObject({
    projectId: 'p1', tab: 'library', syncedSessionId: 'hub-session-7',
  });
});
