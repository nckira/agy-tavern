import React, { useEffect, useMemo, useRef } from 'react';
import {
  buildHelperScriptsStageHtml,
  buildSandboxedSrcDoc,
  type SandboxedCardMessage,
} from '../../core/regex/cardDomRewrite.ts';
import type { TavernHelperScript } from '../../core/mvu/mvuEngine.ts';

interface MvuZodRuntimeHostProps {
  cardId: string;
  scripts: TavernHelperScript[];
  variables: Record<string, string>;
  structuredVariables?: Record<string, unknown>;
  globalVariables: Record<string, string>;
  messages?: SandboxedCardMessage[];
  onMutateVariables: (scope: string, nextVars: Record<string, unknown>) => void;
  onSchemaCountChange?: (count: number) => void;
}

/**
 * Silent background iframe running enabled card/preset MVU Zod schema scripts
 * (`registerMvuSchema`) so Zod validation and derived fields stay active across turns.
 */
export const MvuZodRuntimeHost: React.FC<MvuZodRuntimeHostProps> = ({
  cardId,
  scripts,
  variables,
  structuredVariables,
  globalVariables,
  messages,
  onMutateVariables,
  onSchemaCountChange,
}) => {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const loadedRef = useRef(false);
  const lastPushedStatJsonRef = useRef('');
  const frameId = useMemo(() => `mvuzod-${Math.random().toString(36).slice(2, 9)}`, []);

  const mutateRef = useRef(onMutateVariables);
  const schemaCountRef = useRef(onSchemaCountChange);
  const latestRef = useRef({ variables, structuredVariables, globalVariables, messages });
  mutateRef.current = onMutateVariables;
  schemaCountRef.current = onSchemaCountChange;
  latestRef.current = { variables, structuredVariables, globalVariables, messages };

  const signature = useMemo(
    () => `${cardId}:${scripts.map((s) => `${s.id}:${s.content.length}`).join('|')}`,
    [cardId, scripts],
  );

  useEffect(() => {
    loadedRef.current = false;
    lastPushedStatJsonRef.current = '';
    schemaCountRef.current?.(0);
  }, [signature]);

  useEffect(() => {
    const handler = (evt: MessageEvent) => {
      const win = iframeRef.current?.contentWindow;
      if (!win || evt.source !== win) return;
      const data = evt.data as Record<string, unknown> | null;
      if (!data || data.source !== 'agy-tavern-card' || data.frameId !== frameId) return;

      if (data.type === 'schemaRegistered' && typeof data.count === 'number') {
        schemaCountRef.current?.(data.count);
      } else if (
        data.type === 'mutateVars' &&
        typeof data.scope === 'string' &&
        data.variables &&
        typeof data.variables === 'object'
      ) {
        const incoming = data.variables as Record<string, unknown>;
        const statObj =
          incoming.stat_data && typeof incoming.stat_data === 'object'
            ? incoming.stat_data
            : incoming;
        const json = JSON.stringify(statObj);
        if (json !== lastPushedStatJsonRef.current) {
          lastPushedStatJsonRef.current = json;
          mutateRef.current(data.scope, incoming);
        }
      }
    };
    window.addEventListener('message', handler);
    return () => window.removeEventListener('message', handler);
  }, [frameId]);

  useEffect(() => {
    const win = iframeRef.current?.contentWindow;
    if (!win || !loadedRef.current) return;
    const json = JSON.stringify(structuredVariables ?? {});
    if (json === lastPushedStatJsonRef.current) return;
    lastPushedStatJsonRef.current = json;
    win.postMessage(
      {
        source: 'agy-tavern-host',
        type: 'vars',
        variables,
        structuredVariables,
        globalVariables,
      },
      '*',
    );
  }, [variables, structuredVariables, globalVariables]);

  const srcDoc = useMemo(() => {
    if (scripts.length === 0) return '';
    const stageHtml = buildHelperScriptsStageHtml(scripts);
    return buildSandboxedSrcDoc({
      html: stageHtml,
      frameId,
      variables,
      structuredVariables,
      globalVariables,
      messages,
      theme: 'dark',
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, frameId]);

  if (!srcDoc) return null;

  return (
    <iframe
      key={signature}
      ref={iframeRef}
      title="AgyTavern MVU Zod Runtime"
      sandbox="allow-scripts allow-same-origin"
      srcDoc={srcDoc}
      onLoad={() => {
        loadedRef.current = true;
        const latest = latestRef.current;
        const json = JSON.stringify(latest.structuredVariables ?? {});
        if (json !== lastPushedStatJsonRef.current) {
          lastPushedStatJsonRef.current = json;
          iframeRef.current?.contentWindow?.postMessage(
            {
              source: 'agy-tavern-host',
              type: 'vars',
              variables: latest.variables,
              structuredVariables: latest.structuredVariables,
              globalVariables: latest.globalVariables,
            },
            '*',
          );
        }
      }}
      style={{ display: 'none', width: 0, height: 0, border: 0 }}
    />
  );
};
