import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '@/utils/api';
import { endpointIsValid, type Connector, type ConnectorTestEntry } from '@/utils/connectors';

interface Options {
  readOnly: boolean;
  onUpdateEndpoint: (endpoint: string, sameInstance?: true) => Promise<boolean>;
  onTest: (endpoint?: string) => Promise<ConnectorTestEntry | null>;
  onNotify: (message: string) => void;
}

/**
 * Brouillon de l'URL d'un connecteur : saisie, validation, enregistrement,
 * confirmation du déplacement Ascender, retour à l'origine (non gérés) et
 * test réel. Partagé par la carte URL et le bandeau « à retester ».
 */
export default function useEndpointEditor(connector: Connector, { readOnly, onUpdateEndpoint, onTest, onNotify }: Options) {
  const { t } = useTranslation();
  const managed = Boolean(connector.managed);
  const managedAscender = managed && connector.kind === 'ascender';
  const canEdit = !readOnly && (!managed || (managedAscender && connector.endpointEditable === true));
  const [endpoint, setEndpoint] = useState(connector.endpoint);
  const [error, setError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<Pick<ConnectorTestEntry, 'ok' | 'latency' | 'error'> | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [confirmMove, setConfirmMove] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const normalized = (value: string) => managedAscender ? value.trim().replace(/\/+$/, '') : value.trim();
  const dirty = normalized(endpoint) !== normalized(connector.endpoint);

  const edit = (value: string) => {
    if (!canEdit || savingRef.current) return;
    setEndpoint(value);
    setError(null);
    setTestResult(null);
    setConfirmMove(false);
  };

  const rejectInvalid = () => {
    setError(t('admin_endpoint_invalid'));
    setTestResult(null);
  };

  const persist = async (next: string, reset = false, sameInstance?: true) => {
    if (!canEdit || savingRef.current) return;
    if (managedAscender && sameInstance !== true) return;
    savingRef.current = true;
    setSaving(true);
    setError(null);
    setTestResult(null);
    try {
      const saved = managedAscender
        ? await onUpdateEndpoint(next, sameInstance)
        : await onUpdateEndpoint(next);
      if (!saved) {
        setError(t('admin_endpoint_save_failed'));
        return;
      }
      setEndpoint(next);
      setConfirmMove(false);
      setConfirmReset(false);
      if (!managedAscender) {
        onNotify(t(reset ? 'admin_endpoint_reset_done' : 'admin_endpoint_saved', { name: connector.name }));
      }
    } catch (err) {
      setError(t(err instanceof ApiError && err.status === 403
        ? 'admin_endpoint_forbidden'
        : err instanceof ApiError && err.status === 400
          ? 'admin_endpoint_invalid'
          : 'admin_endpoint_save_failed'));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const save = async () => {
    if (!canEdit || savingRef.current || testing || !dirty) return;
    const next = normalized(endpoint);
    if (!endpointIsValid(next)) {
      rejectInvalid();
      return;
    }
    if (managedAscender) {
      setConfirmMove(true);
      return;
    }
    await persist(next);
  };

  const confirmSave = async () => {
    if (!managedAscender || !confirmMove || !dirty) return;
    const next = normalized(endpoint);
    if (!endpointIsValid(next)) {
      rejectInvalid();
      return;
    }
    await persist(next, false, true);
  };

  const reset = async () => {
    if (managed || testing) return;
    await persist(connector.endpointDefault, true);
  };

  /** Un test Ascender utilise toujours l'URL enregistrée, jamais le brouillon. */
  const test = async () => {
    if (readOnly || savingRef.current || testing) return;
    const next = endpoint.trim();
    if (!managed && !endpointIsValid(next)) {
      rejectInvalid();
      return;
    }
    setError(null);
    setTesting(true);
    setTestResult(null);
    try {
      const entry = await onTest(managed ? undefined : next);
      if (entry) setTestResult({ ok: entry.ok, latency: entry.latency, error: entry.error });
    } finally {
      setTesting(false);
    }
  };

  return {
    endpoint,
    dirty,
    canEdit,
    readOnly,
    saving,
    confirmMove,
    setConfirmMove,
    confirmSave,
    error,
    testing,
    testResult,
    confirmReset,
    setConfirmReset,
    edit,
    save,
    reset,
    test,
  };
}

export type EndpointEditor = ReturnType<typeof useEndpointEditor>;
