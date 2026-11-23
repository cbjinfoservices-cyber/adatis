import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/utils/api';
import { reloadStore } from '@/utils/store';
import { toConfigBundle, type Connector } from '@/utils/connectors';
import useEndpointEditor from '@/pages/admin/connectors/components/detail/useEndpointEditor';
import useConnectorActions from '@/pages/admin/connectors/useConnectorActions';

// Petit harnais de hooks sans DOM : les appels successifs conservent leurs états.
const hooks = vi.hoisted(() => ({ values: [] as unknown[], cursor: 0 }));
vi.mock('react', async (importOriginal) => ({
  ...await importOriginal<typeof import('react')>(),
  useState: (initial: unknown) => {
    const index = hooks.cursor++;
    if (!(index in hooks.values)) hooks.values[index] = initial;
    return [hooks.values[index], (next: unknown) => { hooks.values[index] = next; }];
  },
  useRef: (initial: unknown) => {
    const index = hooks.cursor++;
    if (!(index in hooks.values)) hooks.values[index] = { current: initial };
    return hooks.values[index];
  },
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/utils/store', () => ({ reloadStore: vi.fn().mockResolvedValue(undefined) }));

const connector = (overrides: Partial<Connector> = {}): Connector => ({
  id: 'ascender-main', kind: 'ascender', managed: true, endpointEditable: true, name: 'Ascender',
  endpoint: 'https://old.example.com', endpointDefault: 'https://original.example.com',
  authMode: 'OAuth2', version: '1', health: 'healthy', latencyMs: 10, uptime: 100,
  lastSync: null, jobs24h: 0, successRate: 100, scope: 'platform',
  capabilities: [], checks: [], catalog: [], tests: [], ...overrides,
});

function setupEditor(item = connector()) {
  const options = {
    readOnly: false,
    onUpdateEndpoint: vi.fn<(endpoint: string, sameInstance?: true) => Promise<boolean>>().mockResolvedValue(true),
    onTest: vi.fn().mockResolvedValue(null),
    onNotify: vi.fn(),
  };
  const useRenderEditor = () => {
    hooks.cursor = 0;
    return useEndpointEditor(item, options);
  };
  return { render: useRenderEditor, options };
}

beforeEach(() => {
  hooks.values = [];
  hooks.cursor = 0;
  vi.clearAllMocks();
  vi.mocked(reloadStore).mockReset().mockResolvedValue(undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('édition de l’URL depuis la fiche', () => {
  it.each([undefined, false])('garde l’URL gérée en lecture seule lorsque endpointEditable vaut %s', async (endpointEditable) => {
    const { render, options } = setupEditor(connector({ endpointEditable }));
    expect(render().canEdit).toBe(false);
    render().edit('https://new.example.com');
    await render().save();
    await render().confirmSave();
    await render().reset();
    expect(render().endpoint).toBe('https://old.example.com');
    expect(render().confirmMove).toBe(false);
    expect(options.onUpdateEndpoint).not.toHaveBeenCalled();
    await render().test();
    expect(options.onTest).toHaveBeenCalledWith(undefined);
  });

  it('bloque une confirmation ouverte si le serveur retire la capacité d’édition', async () => {
    const item = connector();
    const { render, options } = setupEditor(item);
    render().edit('https://new.example.com');
    await render().save();
    expect(render().confirmMove).toBe(true);
    item.endpointEditable = false;
    await render().confirmSave();
    expect(render().canEdit).toBe(false);
    expect(options.onUpdateEndpoint).not.toHaveBeenCalled();
  });

  it('exige une confirmation Ascender et attend le PATCH sans toast ni double envoi', async () => {
    const { render, options } = setupEditor();
    let resolve!: (success: boolean) => void;
    options.onUpdateEndpoint.mockReturnValue(new Promise<boolean>((done) => { resolve = done; }));
    render().edit(' https://new.example.com/ ');
    await render().confirmSave();
    expect(options.onUpdateEndpoint).not.toHaveBeenCalled();
    await render().save();
    expect(render().confirmMove).toBe(true);
    expect(options.onUpdateEndpoint).not.toHaveBeenCalled();
    const pending = render().confirmSave();
    expect(render().saving).toBe(true);
    expect(options.onUpdateEndpoint).toHaveBeenCalledWith('https://new.example.com', true);
    await render().confirmSave();
    render().edit('https://other.example.com');
    expect(render().endpoint).toBe(' https://new.example.com/ ');
    expect(options.onUpdateEndpoint).toHaveBeenCalledTimes(1);
    expect(options.onNotify).not.toHaveBeenCalled();
    resolve(true);
    await pending;
    expect(render().saving).toBe(false);
    expect(render().confirmMove).toBe(false);
    expect(options.onNotify).not.toHaveBeenCalled();
  });

  it.each([
    [400, 'admin_endpoint_invalid'],
    [403, 'admin_endpoint_forbidden'],
    [500, 'admin_endpoint_save_failed'],
    [0, 'admin_endpoint_save_failed'],
  ])('affiche l’échec HTTP %s, conserve le brouillon et permet de réessayer', async (status, error) => {
    const { render, options } = setupEditor();
    options.onUpdateEndpoint.mockRejectedValueOnce(new ApiError('failure', status));
    render().edit('https://new.example.com');
    await render().save();
    await render().confirmSave();
    expect(render().error).toBe(error);
    expect(render().endpoint).toBe('https://new.example.com');
    expect(render().confirmMove).toBe(true);
    expect(render().saving).toBe(false);
    expect(options.onNotify).not.toHaveBeenCalled();
    await render().confirmSave();
    expect(render().error).toBeNull();
    expect(options.onUpdateEndpoint).toHaveBeenCalledTimes(2);
  });

  it('ne traite pas un retour false comme un succès', async () => {
    const { render, options } = setupEditor();
    options.onUpdateEndpoint.mockResolvedValue(false);
    render().edit('https://new.example.com');
    await render().save();
    await render().confirmSave();
    expect(render().error).toBe('admin_endpoint_save_failed');
    expect(options.onNotify).not.toHaveBeenCalled();
  });

  it('ignore une URL inchangée et rejette une URL invalide avant confirmation', async () => {
    const { render, options } = setupEditor();
    render().edit(' https://old.example.com/ ');
    expect(render().dirty).toBe(false);
    await render().save();
    expect(render().confirmMove).toBe(false);
    render().edit('not-a-url');
    await render().save();
    expect(render().error).toBe('admin_endpoint_invalid');
    expect(render().confirmMove).toBe(false);
    expect(options.onUpdateEndpoint).not.toHaveBeenCalled();
  });

  it('annule la confirmation sans sauvegarder', async () => {
    const { render, options } = setupEditor();
    render().edit('https://new.example.com');
    await render().save();
    render().setConfirmMove(false);
    await render().confirmSave();
    expect(options.onUpdateEndpoint).not.toHaveBeenCalled();
  });

  it('interdit le reset Ascender et teste uniquement l’URL enregistrée', async () => {
    const { render, options } = setupEditor();
    render().edit('https://new.example.com');
    await render().reset();
    await render().test();
    expect(options.onUpdateEndpoint).not.toHaveBeenCalled();
    expect(options.onTest).toHaveBeenCalledWith(undefined);
  });

  it('bloque toutes les écritures et les tests en lecture seule, même après confirmation ouverte', async () => {
    const { render, options } = setupEditor();
    render().edit('https://new.example.com');
    await render().save();
    options.readOnly = true;
    render().edit('https://other.example.com');
    await render().confirmSave();
    await render().save();
    await render().reset();
    await render().test();
    expect(render().canEdit).toBe(false);
    expect(render().endpoint).toBe('https://new.example.com');
    expect(options.onUpdateEndpoint).not.toHaveBeenCalled();
    expect(options.onTest).not.toHaveBeenCalled();
  });

  it('ne rend pas les autres connecteurs gérés modifiables', async () => {
    const { render, options } = setupEditor(connector({ kind: 'jenkins' }));
    expect(render().canEdit).toBe(false);
    render().edit('https://new.example.com');
    await render().save();
    expect(options.onUpdateEndpoint).not.toHaveBeenCalled();
  });

  it('garde la sauvegarde et le reset ordinaires, mais attend leur succès pour notifier', async () => {
    const { render, options } = setupEditor(connector({ kind: 'jenkins', managed: false, endpointEditable: false }));
    let resolve!: (success: boolean) => void;
    options.onUpdateEndpoint.mockReturnValueOnce(new Promise<boolean>((done) => { resolve = done; }));
    render().edit('https://new.example.com');
    const pending = render().save();
    expect(render().confirmMove).toBe(false);
    expect(options.onNotify).not.toHaveBeenCalled();
    resolve(true);
    await pending;
    expect(options.onNotify).toHaveBeenCalledWith('admin_endpoint_saved');
    await render().reset();
    expect(options.onUpdateEndpoint).toHaveBeenLastCalledWith('https://original.example.com');
    expect(options.onNotify).toHaveBeenLastCalledWith('admin_endpoint_reset_done');
    options.onNotify.mockClear();
    options.onUpdateEndpoint.mockRejectedValueOnce(new ApiError('failure', 500));
    render().edit('https://failure.example.com');
    await render().save();
    expect(options.onNotify).not.toHaveBeenCalled();
  });
});

describe('PATCH endpoint et révocation des sessions', () => {
  it.each([200, 204])('préserve le succès HTTP %s après révocation immédiate, du client HTTP à la redirection', async (status) => {
    const actualStore = await vi.importActual<typeof import('@/utils/store')>('@/utils/store');
    vi.mocked(reloadStore).mockImplementation(actualStore.reloadStore);
    let sessionRevoked = false;
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      if (init?.method === 'PATCH') {
        sessionRevoked = true;
        return new Response(status === 204 ? null : JSON.stringify(connector({ endpoint: 'https://new.example.com' })), { status });
      }
      return new Response(JSON.stringify({ error: 'session_expired' }), { status: sessionRevoked ? 401 : 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const replace = vi.fn();
    const dispatchEvent = vi.fn();
    vi.stubGlobal('window', { location: { replace }, dispatchEvent });
    const notify = vi.fn();
    const item = connector();
    const actions = useConnectorActions([item], notify);
    hooks.values = [];
    const { render, options } = setupEditor(item);
    options.onUpdateEndpoint.mockImplementation((endpoint, sameInstance) => actions.updateEndpoint(item, endpoint, sameInstance));

    render().edit('https://new.example.com');
    await render().save();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
    await render().confirmSave();

    expect(sessionRevoked).toBe(true);
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith('/api/connectors/ascender-main', expect.objectContaining({
      method: 'PATCH',
      credentials: 'include',
      body: JSON.stringify({ endpoint: 'https://new.example.com', sameInstance: true }),
    }));
    expect(reloadStore).not.toHaveBeenCalled();
    expect(replace).toHaveBeenCalledExactlyOnceWith('/login');
    expect(dispatchEvent).not.toHaveBeenCalled();
    expect(render().error).toBeNull();
    expect(render().saving).toBe(false);
    expect(render().confirmMove).toBe(false);
    expect(options.onNotify).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it('ne confond pas un PATCH réellement refusé en 401 avec un succès', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ error: 'session_expired' }), { status: 401 }),
    ));
    const replace = vi.fn();
    const dispatchEvent = vi.fn();
    vi.stubGlobal('window', { location: { replace }, dispatchEvent });
    const actions = useConnectorActions([connector()], vi.fn());
    await expect(actions.updateEndpoint(connector(), 'https://new.example.com', true)).rejects.toMatchObject({ status: 401 });
    expect(dispatchEvent).toHaveBeenCalledOnce();
    expect(replace).not.toHaveBeenCalled();
    expect(reloadStore).not.toHaveBeenCalled();
  });

  it('ne transmet aucun PATCH géré sans confirmation explicite, même si l’édition est activée', async () => {
    const patch = vi.spyOn(api, 'patch').mockResolvedValue({});
    const actions = useConnectorActions([connector()], vi.fn());
    expect(await actions.updateEndpoint(connector(), 'https://new.example.com')).toBe(false);
    expect(patch).not.toHaveBeenCalled();
    expect(reloadStore).not.toHaveBeenCalled();
  });

  it.each([undefined, false])('ne transmet aucun PATCH géré lorsque endpointEditable vaut %s', async (endpointEditable) => {
    const patch = vi.spyOn(api, 'patch').mockResolvedValue({});
    const replace = vi.fn();
    vi.stubGlobal('window', { location: { replace } });
    const item = connector({ endpointEditable });
    const actions = useConnectorActions([item], vi.fn());
    expect(await actions.updateEndpoint(item, 'https://new.example.com', true)).toBe(false);
    expect(patch).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
    expect(reloadStore).not.toHaveBeenCalled();
  });

  it('redirige seulement après le succès du PATCH ciblé, sans rechargement authentifié', async () => {
    let resolve!: () => void;
    const patch = vi.spyOn(api, 'patch').mockReturnValue(new Promise<void>((done) => { resolve = done; }));
    const replace = vi.fn();
    vi.stubGlobal('window', { location: { replace } });
    const notify = vi.fn();
    const actions = useConnectorActions([connector()], notify);
    const pending = actions.updateEndpoint(connector(), 'https://new.example.com', true);
    expect(patch).toHaveBeenCalledExactlyOnceWith('/connectors/ascender-main', {
      endpoint: 'https://new.example.com', sameInstance: true,
    });
    expect(replace).not.toHaveBeenCalled();
    expect(reloadStore).not.toHaveBeenCalled();
    resolve();
    expect(await pending).toBe(true);
    expect(replace).toHaveBeenCalledExactlyOnceWith('/login');
    expect(reloadStore).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it('ne redirige pas et ne notifie pas un succès si le PATCH échoue', async () => {
    vi.spyOn(api, 'patch').mockRejectedValue(new ApiError('failure', 403));
    const replace = vi.fn();
    vi.stubGlobal('window', { location: { replace } });
    const notify = vi.fn();
    const actions = useConnectorActions([connector()], notify);
    await expect(actions.updateEndpoint(connector(), 'https://new.example.com', true)).rejects.toMatchObject({ status: 403 });
    expect(replace).not.toHaveBeenCalled();
    expect(reloadStore).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it('recharge normalement les autres connecteurs sans redirection', async () => {
    const patch = vi.spyOn(api, 'patch').mockResolvedValue({});
    const replace = vi.fn();
    vi.stubGlobal('window', { location: { replace } });
    const item = connector({ id: 'jenkins', kind: 'jenkins', managed: false, endpointEditable: false });
    const actions = useConnectorActions([item], vi.fn());
    await actions.updateEndpoint(item, 'https://new.example.com');
    expect(patch).toHaveBeenCalledExactlyOnceWith('/connectors/jenkins', { endpoint: 'https://new.example.com' });
    expect(reloadStore).toHaveBeenCalledOnce();
    expect(replace).not.toHaveBeenCalled();
  });

  it('ne modifie pas une URL gérée par import, mais conserve celle des autres connecteurs', async () => {
    const patch = vi.spyOn(api, 'patch').mockResolvedValue({});
    const managed = connector();
    const ordinary = connector({ id: 'jenkins', kind: 'jenkins', managed: false, name: 'Jenkins' });
    const actions = useConnectorActions([managed, ordinary], vi.fn());
    const entries = toConfigBundle([managed, ordinary]).connectors.map((entry) => ({
      ...entry, endpoint: 'https://imported.example.com',
    }));
    expect(await actions.importConfig(entries)).toBe(true);
    expect(patch).toHaveBeenNthCalledWith(1, '/connectors/ascender-main', { name: 'Ascender', notes: '' });
    expect(patch).toHaveBeenNthCalledWith(2, '/connectors/jenkins', {
      name: 'Jenkins', notes: '', endpoint: 'https://imported.example.com',
    });
  });
});
