import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  buildProseBeautifierSrcDoc,
  buildSandboxedSrcDoc,
  type SandboxedCardMessage,
} from '../../core/regex/cardDomRewrite.ts';

export type { SandboxedCardMessage };

// Shared in-memory UI storage across sandboxed card iframes (e.g. theme toggles like Maestro: Genesis)
// so cards never throw SecurityError in opaque sandboxed frames and don't clutter RPG chat variables.
const SHARED_CARD_STORAGE = new Map<string, string>();

export interface SandboxedCardFrameProps {
  html: string;
  proseBeautifierScripts?: Array<{ name: string; content: string }>;
  charName?: string;
  messageId?: number;
  variables: Record<string, string>;
  composerText?: string;
  theme?: 'dark' | 'light';
  onSendReply: (text: string) => void;
  onComposerAction?: (mode: 'send' | 'replace' | 'append', text: string) => void;
  onSetVariable: (key: string, value: string) => void;
  structuredVariables?: Record<string, unknown>;
  globalVariables?: Record<string, string>;
  messages?: SandboxedCardMessage[];
  proxyBaseUrl?: string;
  proxyToken?: string;
  onRunSlash?: (script: string) => Promise<string | void>;
  onMutateVariables?: (scope: string, nextVars: Record<string, unknown>) => void;
  onCreateCardFromDraft?: (
    draft: Record<string, unknown>,
    switchToCard: boolean,
  ) => Promise<{ id: string; name: string; switched?: boolean }>;
}

export const SandboxedCardFrame: React.FC<SandboxedCardFrameProps> = ({
  html,
  proseBeautifierScripts,
  charName,
  messageId,
  variables,
  composerText = '',
  theme = 'dark',
  onSendReply,
  onComposerAction,
  onSetVariable,
  structuredVariables,
  globalVariables,
  messages,
  proxyBaseUrl,
  proxyToken,
  onRunSlash,
  onMutateVariables,
  onCreateCardFromDraft,
}) => {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [height, setHeight] = useState<number>(180);
  const [hidden, setHidden] = useState<boolean>(false);
  const frameId = useMemo(() => Math.random().toString(36).slice(2, 10), []);

  const mountedRef = useRef(true);
  const replyRef = useRef(onSendReply);
  const composerActionRef = useRef(onComposerAction);
  const setVarRef = useRef(onSetVariable);
  const runSlashRef = useRef(onRunSlash);
  const mutateVarsRef = useRef(onMutateVariables);
  const createDraftRef = useRef(onCreateCardFromDraft);
  const latestPropsRef = useRef({
    variables,
    structuredVariables,
    globalVariables,
    messages,
    composerText,
    theme,
  });

  replyRef.current = onSendReply;
  composerActionRef.current = onComposerAction;
  setVarRef.current = onSetVariable;
  runSlashRef.current = onRunSlash;
  mutateVarsRef.current = onMutateVariables;
  createDraftRef.current = onCreateCardFromDraft;
  latestPropsRef.current = {
    variables,
    structuredVariables,
    globalVariables,
    messages,
    composerText,
    theme,
  };

  useEffect(() => {
    setHidden(false);
  }, [html]);

  useEffect(() => {
    mountedRef.current = true;
    const handler = (event: MessageEvent) => {
      const win = iframeRef.current?.contentWindow;
      if (!win || event.source !== win) return;
      const data = event.data as Record<string, unknown> | null;
      if (!data) return;

      // Support CatGod standard resizeIframe messages directly from matched contentWindow
      if (data.type === 'resizeIframe' && typeof data.height === 'number') {
        const clamped = Math.max(48, Math.min(2400, Math.ceil(data.height)));
        setHeight(clamped);
        return;
      }

      if (data.source !== 'agy-tavern-card' || data.frameId !== frameId) return;

      if (data.type === 'resize' && typeof data.height === 'number') {
        const clamped = Math.max(48, Math.min(2400, Math.ceil(data.height)));
        setHeight(clamped);
      } else if (data.type === 'composerAction' && typeof data.text === 'string') {
        const mode =
          data.mode === 'replace' || data.mode === 'append' || data.mode === 'send'
            ? data.mode
            : 'send';
        if (composerActionRef.current) {
          composerActionRef.current(mode, data.text);
        } else if (mode === 'send') {
          replyRef.current(data.text);
        }
      } else if (data.type === 'sendReply' && typeof data.text === 'string') {
        if (composerActionRef.current) {
          composerActionRef.current('send', data.text);
        } else {
          replyRef.current(data.text);
        }
      } else if (
        data.type === 'setVar' &&
        typeof data.key === 'string' &&
        typeof data.value === 'string'
      ) {
        setVarRef.current(data.key, data.value);
      } else if (
        data.type === 'mutateVars' &&
        typeof data.scope === 'string' &&
        data.variables &&
        typeof data.variables === 'object'
      ) {
        mutateVarsRef.current?.(data.scope, data.variables as Record<string, unknown>);
      } else if (data.type === 'runSlash' && typeof data.requestId === 'string') {
        const requestId = data.requestId;
        const command = typeof data.command === 'string' ? data.command : '';
        const runner = runSlashRef.current;
        if (!runner) {
          win.postMessage(
            { source: 'agy-tavern-host', type: 'slashResult', requestId, ok: true, result: '' },
            '*',
          );
          return;
        }
        Promise.resolve(runner(command))
          .then((result) => {
            if (!mountedRef.current) return;
            const targetWin = iframeRef.current?.contentWindow;
            if (targetWin) {
              targetWin.postMessage(
                {
                  source: 'agy-tavern-host',
                  type: 'slashResult',
                  requestId,
                  ok: true,
                  result: typeof result === 'string' ? result : '',
                },
                '*',
              );
            }
          })
          .catch((err: unknown) => {
            if (!mountedRef.current) return;
            const targetWin = iframeRef.current?.contentWindow;
            if (targetWin) {
              targetWin.postMessage(
                {
                  source: 'agy-tavern-host',
                  type: 'slashResult',
                  requestId,
                  ok: false,
                  error: err instanceof Error ? err.message : String(err),
                },
                '*',
              );
            }
          });
      } else if (data.type === 'createCardFromDraft' && typeof data.requestId === 'string') {
        const requestId = data.requestId;
        const creator = createDraftRef.current;
        if (!creator) {
          win.postMessage(
            {
              source: 'agy-tavern-host',
              type: 'draftSaved',
              requestId,
              ok: false,
              error: 'Host createCardFromDraft handler unavailable',
            },
            '*',
          );
          return;
        }
        const draftObj =
          data.draft && typeof data.draft === 'object'
            ? (data.draft as Record<string, unknown>)
            : {};
        Promise.resolve(creator(draftObj, Boolean(data.switchToCard)))
          .then((result) => {
            if (!mountedRef.current) return;
            const targetWin = iframeRef.current?.contentWindow;
            if (targetWin) {
              targetWin.postMessage(
                {
                  source: 'agy-tavern-host',
                  type: 'draftSaved',
                  requestId,
                  ok: true,
                  result,
                },
                '*',
              );
            }
          })
          .catch((err: unknown) => {
            if (!mountedRef.current) return;
            const targetWin = iframeRef.current?.contentWindow;
            if (targetWin) {
              targetWin.postMessage(
                {
                  source: 'agy-tavern-host',
                  type: 'draftSaved',
                  requestId,
                  ok: false,
                  error: err instanceof Error ? err.message : String(err),
                },
                '*',
              );
            }
          });
      } else if (data.type === 'cardStorage') {
        if (data.op === 'set' && typeof data.key === 'string' && typeof data.value === 'string') {
          SHARED_CARD_STORAGE.set(data.key, data.value);
        } else if (data.op === 'remove' && typeof data.key === 'string') {
          SHARED_CARD_STORAGE.delete(data.key);
        } else if (data.op === 'clear') {
          SHARED_CARD_STORAGE.clear();
        }
      } else if (data.type === 'hideFrame') {
        setHidden(true);
      }
    };

    window.addEventListener('message', handler);
    return () => {
      mountedRef.current = false;
      window.removeEventListener('message', handler);
    };
  }, [frameId]);

  useEffect(() => {
    const win = iframeRef.current?.contentWindow;
    if (win) {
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
    }
  }, [variables, structuredVariables, globalVariables]);

  useEffect(() => {
    const win = iframeRef.current?.contentWindow;
    if (win && messages !== undefined) {
      win.postMessage({ source: 'agy-tavern-host', type: 'messages', messages }, '*');
    }
  }, [messages]);

  useEffect(() => {
    const win = iframeRef.current?.contentWindow;
    if (win) {
      win.postMessage({ source: 'agy-tavern-host', type: 'composer', text: composerText }, '*');
    }
  }, [composerText]);

  useEffect(() => {
    const win = iframeRef.current?.contentWindow;
    if (win) {
      win.postMessage({ type: 'catgod-oracle:theme', theme }, '*');
    }
  }, [theme]);

  const proseSignature = proseBeautifierScripts
    ? proseBeautifierScripts.map((s) => `${s.name}:${s.content.length}`).join('|')
    : '';

  const srcDoc = useMemo(() => {
    if (proseBeautifierScripts && proseBeautifierScripts.length > 0) {
      return buildProseBeautifierSrcDoc(html, proseBeautifierScripts, {
        frameId,
        charName,
        messageId,
        variables,
        structuredVariables,
        globalVariables,
        messages,
        composerText,
        theme,
        proxyBaseUrl,
        proxyToken,
        cardStorage: Object.fromEntries(SHARED_CARD_STORAGE),
      });
    }
    return buildSandboxedSrcDoc({
      html,
      frameId,
      variables,
      structuredVariables,
      globalVariables,
      messages,
      composerText,
      theme,
      proxyBaseUrl,
      proxyToken,
      cardStorage: Object.fromEntries(SHARED_CARD_STORAGE),
    });
    // Dynamic updates (vars, messages, composer, theme) stream via postMessage without reloading the iframe.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [html, proseSignature, charName, messageId, frameId, proxyBaseUrl, proxyToken]);

  if (hidden) return null;

  return (
    <iframe
      ref={iframeRef}
      title="AgyTavern Interactive Card"
      sandbox="allow-scripts"
      srcDoc={srcDoc}
      onLoad={() => {
        const win = iframeRef.current?.contentWindow;
        if (win) {
          const latest = latestPropsRef.current;
          win.postMessage({ type: 'catgod-oracle:theme', theme: latest.theme }, '*');
          win.postMessage(
            { source: 'agy-tavern-host', type: 'composer', text: latest.composerText },
            '*',
          );
          win.postMessage(
            {
              source: 'agy-tavern-host',
              type: 'vars',
              variables: latest.variables,
              structuredVariables: latest.structuredVariables,
              globalVariables: latest.globalVariables,
            },
            '*',
          );
          if (latest.messages !== undefined) {
            win.postMessage(
              { source: 'agy-tavern-host', type: 'messages', messages: latest.messages },
              '*',
            );
          }
        }
      }}
      style={{
        width: '100%',
        height: `${height}px`,
        border: 'none',
        borderRadius: '10px',
        background: 'transparent',
        display: 'block',
        marginTop: '8px',
      }}
    />
  );
};
