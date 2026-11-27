import React, { useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  Image as ImageIcon,
  Plus,
  RotateCcw,
  Sliders,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { CharacterCard, ChatNode } from '../../core/types.ts';
import { CardAvatar } from './CardAvatar.tsx';
import '../visualStage.css';

export interface StageConfig {
  backdropId: string;
  customBackdropUrl?: string;
  blurPx: number;
  dimOpacity: number;
  spriteEnabled: boolean;
  spriteScale?: number;
  sprites: Record<string, string>;
}

export const DEFAULT_STAGE_CONFIG: StageConfig = {
  backdropId: 'minimal',
  customBackdropUrl: '',
  blurPx: 6,
  dimOpacity: 0.35,
  spriteEnabled: true,
  spriteScale: 1,
  sprites: {},
};

export interface StagePresetBackdrop {
  id: string;
  name: string;
  subtitle: string;
  cssBackground: string;
  swatchBackground: string;
  effectClass: string;
}

export const STAGE_PRESET_BACKDROPS: StagePresetBackdrop[] = [
  {
    id: 'starry-archive',
    name: '星空档案馆',
    subtitle: '深邃星云与秘藏光斑',
    effectClass: 'stage-preset-starry-archive',
    cssBackground:
      'radial-gradient(ellipse at 18% 15%, rgba(124, 108, 246, 0.36) 0%, transparent 48%), radial-gradient(ellipse at 82% 24%, rgba(56, 189, 248, 0.24) 0%, transparent 45%), radial-gradient(circle at 52% 85%, rgba(168, 85, 247, 0.22) 0%, transparent 52%), linear-gradient(155deg, #090d1b 0%, #121733 52%, #0b1022 100%)',
    swatchBackground:
      'radial-gradient(circle at 25% 25%, #7c6cf6, transparent 55%), linear-gradient(145deg, #0a0f24, #1b2149)',
  },
  {
    id: 'rainy-neon',
    name: '雨夜霓虹',
    subtitle: '赛博巷陌与潮湿倒影',
    effectClass: 'stage-preset-rainy-neon',
    cssBackground:
      'radial-gradient(ellipse at 16% 22%, rgba(236, 72, 153, 0.3) 0%, transparent 46%), radial-gradient(ellipse at 84% 72%, rgba(34, 211, 238, 0.28) 0%, transparent 50%), linear-gradient(170deg, #0c0a18 0%, #17122b 48%, #0a1a28 100%)',
    swatchBackground:
      'linear-gradient(135deg, rgba(236, 72, 153, 0.72) 0%, #17122b 50%, rgba(34, 211, 238, 0.65) 100%)',
  },
  {
    id: 'hearth-study',
    name: '暖炉书房',
    subtitle: '琥珀壁炉与羊皮纸余晖',
    effectClass: 'stage-preset-hearth-study',
    cssBackground:
      'radial-gradient(ellipse at 25% 82%, rgba(245, 158, 11, 0.32) 0%, transparent 52%), radial-gradient(ellipse at 78% 18%, rgba(217, 119, 6, 0.2) 0%, transparent 46%), linear-gradient(160deg, #1a110b 0%, #261810 50%, #140d09 100%)',
    swatchBackground:
      'radial-gradient(circle at 30% 75%, #f59e0b, transparent 60%), linear-gradient(145deg, #2b1a10, #160e09)',
  },
  {
    id: 'abyssal-blue',
    name: '深海幽蓝',
    subtitle: '微光水母与静谧海渊',
    effectClass: 'stage-preset-abyssal-blue',
    cssBackground:
      'radial-gradient(ellipse at 65% 15%, rgba(45, 212, 191, 0.22) 0%, transparent 48%), radial-gradient(ellipse at 22% 72%, rgba(59, 130, 246, 0.28) 0%, transparent 52%), linear-gradient(180deg, #071926 0%, #09253a 46%, #04101b 100%)',
    swatchBackground:
      'radial-gradient(circle at 65% 25%, #2dd4bf, transparent 58%), linear-gradient(180deg, #0a2a42, #04101b)',
  },
  {
    id: 'minimal',
    name: '极简纯享',
    subtitle: '通透原生画布与微光边界',
    effectClass: 'stage-preset-minimal',
    cssBackground:
      'radial-gradient(ellipse at 50% 0%, var(--accent-soft) 0%, transparent 55%), var(--bg-primary)',
    swatchBackground:
      'radial-gradient(circle at 50% 15%, rgba(124, 108, 246, 0.32), transparent 65%), var(--bg-tertiary)',
  },
];

export interface StageBackdropProps {
  config: StageConfig;
  className?: string;
}

export const StageBackdrop: React.FC<StageBackdropProps> = ({ config, className = '' }) => {
  const preset =
    STAGE_PRESET_BACKDROPS.find((p) => p.id === config.backdropId) ?? STAGE_PRESET_BACKDROPS[4];
  const hasCustomImage =
    Boolean(config.customBackdropUrl) &&
    (config.backdropId === 'custom' || config.backdropId === '');

  const blur = Math.max(0, Math.min(30, config.blurPx ?? 0));
  const dim = Math.max(0, Math.min(0.92, config.dimOpacity ?? 0.35));

  return (
    <div
      className={`stage-backdrop-layer ${preset.effectClass} ${className}`.trim()}
      aria-hidden="true"
    >
      <div
        className="stage-backdrop-media"
        style={{
          backgroundImage: hasCustomImage ? `url("${config.customBackdropUrl}")` : preset.cssBackground,
          backgroundSize: hasCustomImage ? 'cover' : '100% 100%',
          backgroundPosition: 'center',
          filter: blur > 0 ? `blur(${blur}px)` : undefined,
          transform: blur > 0 ? `scale(${1 + blur * 0.008})` : undefined,
        }}
      />
      <div className="stage-backdrop-atmosphere" />
      <div
        className="stage-backdrop-dim"
        style={{
          opacity: config.backdropId === 'minimal' && !hasCustomImage ? dim * 0.25 : dim,
        }}
      />
    </div>
  );
};

interface EmotionRule {
  emotion: string;
  label: string;
  keywords: string[];
}

const EMOTION_RULES: EmotionRule[] = [
  {
    emotion: 'happy',
    label: '开心',
    keywords: ['开心', '高兴', '微笑', '笑着', '轻笑', '大笑', '喜悦', '愉悦', '欣喜', 'happy', 'smile', 'laugh', 'grin', 'cheerful'],
  },
  {
    emotion: 'shy',
    label: '害羞',
    keywords: ['害羞', '脸红', '羞涩', '娇羞', '羞赧', '绯红', '不好意思', 'blush', 'shy', 'flustered', 'embarrassed'],
  },
  {
    emotion: 'love',
    label: '心动',
    keywords: ['爱慕', '心动', '温柔', '宠溺', '深情', '依恋', '喜欢你', 'love', 'affection', 'tender', 'adoring'],
  },
  {
    emotion: 'angry',
    label: '生气',
    keywords: ['生气', '愤怒', '恼火', '气愤', '冷哼', '瞪着', '恼怒', '烦躁', 'angry', 'furious', 'mad', 'glare', 'annoyed'],
  },
  {
    emotion: 'sad',
    label: '难过',
    keywords: ['难过', '悲伤', '哭泣', '眼泪', '落泪', '委屈', '沮丧', '失落', '哽咽', 'sad', 'cry', 'tears', 'sorrow'],
  },
  {
    emotion: 'surprised',
    label: '惊讶',
    keywords: ['惊讶', '震惊', '吃惊', '呆住', '愣住', '愕然', '意外', 'surprised', 'shocked', 'startled', 'amazed'],
  },
  {
    emotion: 'thinking',
    label: '思考',
    keywords: ['思考', '沉思', '疑惑', '好奇', '思索', '托腮', '琢磨', 'think', 'wonder', 'curious', 'ponder'],
  },
  {
    emotion: 'scared',
    label: '紧张',
    keywords: ['害怕', '恐惧', '惊恐', '发抖', '紧张', '慌张', '瑟缩', 'scared', 'fear', 'nervous', 'tremble'],
  },
  {
    emotion: 'smug',
    label: '得意',
    keywords: ['得意', '自信', '坏笑', '挑眉', '狡黠', '骄傲', 'smug', 'smirk', 'confident', 'proud'],
  },
];

const EMOTION_KEYS_IN_VARS = ['emotion', 'mood', 'expression', '情绪', '表情', '心情', '神态'];

function findEmotionInObject(obj: unknown, depth = 0): string | null {
  if (!obj || typeof obj !== 'object' || depth > 4) return null;
  if (Array.isArray(obj)) return null;
  const record = obj as Record<string, unknown>;
  for (const [k, v] of Object.entries(record)) {
    const lowerK = k.toLowerCase();
    if (
      typeof v === 'string' &&
      v.trim() &&
      EMOTION_KEYS_IN_VARS.some((ek) => lowerK === ek || lowerK.includes(ek))
    ) {
      return v.trim();
    }
  }
  for (const v of Object.values(record)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const nested = findEmotionInObject(v, depth + 1);
      if (nested) return nested;
    }
  }
  return null;
}

export function detectStageEmotion(options: {
  latestMessage?: ChatNode | string | null;
  structuredVariables?: Record<string, unknown>;
  flatVariables?: Record<string, string>;
}): { emotion: string; label: string; source: 'variable' | 'text' | 'default' } {
  const fromStructured = findEmotionInObject(options.structuredVariables);
  const fromFlat = findEmotionInObject(options.flatVariables);
  const rawVarEmotion = fromStructured || fromFlat;

  if (rawVarEmotion) {
    const lower = rawVarEmotion.toLowerCase();
    for (const rule of EMOTION_RULES) {
      if (
        lower === rule.emotion ||
        lower === rule.label ||
        rule.keywords.some((kw) => lower.includes(kw))
      ) {
        return { emotion: rule.emotion, label: rawVarEmotion, source: 'variable' };
      }
    }
    return { emotion: lower, label: rawVarEmotion, source: 'variable' };
  }

  const rawText =
    typeof options.latestMessage === 'string'
      ? options.latestMessage
      : options.latestMessage?.content ?? '';
  const cleaned = rawText
    .replace(/<UpdateVariable>[\s\S]*?<\/UpdateVariable>/gi, '')
    .replace(/<JSONPatch>[\s\S]*?<\/JSONPatch>/gi, '')
    .toLowerCase();

  if (cleaned) {
    let bestRule: EmotionRule | null = null;
    let bestScore = 0;
    for (const rule of EMOTION_RULES) {
      let score = 0;
      for (const kw of rule.keywords) {
        if (cleaned.includes(kw)) score += 1;
      }
      if (score > bestScore) {
        bestScore = score;
        bestRule = rule;
      }
    }
    if (bestRule) {
      return { emotion: bestRule.emotion, label: bestRule.label, source: 'text' };
    }
  }

  return { emotion: 'default', label: '常态', source: 'default' };
}

function resolveSpriteSrc(sprites: Record<string, string>, emotion: string, label: string): string | null {
  const entries = Object.entries(sprites).filter(([, url]) => Boolean(url));
  if (entries.length === 0) return null;

  const exact = sprites[emotion] || sprites[label];
  if (exact) return exact;

  const lowerEmotion = emotion.toLowerCase();
  const lowerLabel = label.toLowerCase();
  const rule = EMOTION_RULES.find((r) => r.emotion === lowerEmotion || r.label === lowerLabel);

  for (const [k, url] of entries) {
    const lk = k.toLowerCase();
    if (lk === lowerEmotion || lk === lowerLabel) return url;
    if (rule && rule.keywords.some((kw) => lk.includes(kw) || kw.includes(lk))) return url;
  }

  return sprites.default || sprites.neutral || sprites['默认'] || sprites['常态'] || entries[0][1];
}

export interface CharacterSpriteFloatProps {
  config: StageConfig;
  card?: CharacterCard | null;
  latestMessage?: ChatNode | string | null;
  structuredVariables?: Record<string, unknown>;
  flatVariables?: Record<string, string>;
  collapsed?: boolean;
  onToggleCollapse?: (nextCollapsed: boolean) => void;
  className?: string;
}

export const CharacterSpriteFloat: React.FC<CharacterSpriteFloatProps> = ({
  config,
  card,
  latestMessage,
  structuredVariables,
  flatVariables,
  collapsed: controlledCollapsed,
  onToggleCollapse,
  className = '',
}) => {
  const [internalCollapsed, setInternalCollapsed] = useState(false);
  const isCollapsed = controlledCollapsed ?? internalCollapsed;

  const detected = useMemo(
    () =>
      detectStageEmotion({
        latestMessage,
        structuredVariables,
        flatVariables,
      }),
    [latestMessage, structuredVariables, flatVariables],
  );

  if (!config.spriteEnabled) return null;

  const spriteSrc = resolveSpriteSrc(config.sprites || {}, detected.emotion, detected.label);
  const scale = Math.max(0.75, Math.min(1.35, config.spriteScale ?? 1));
  const charName = card?.name || '角色立绘';

  const handleToggle = () => {
    const next = !isCollapsed;
    if (onToggleCollapse) onToggleCollapse(next);
    else setInternalCollapsed(next);
  };

  if (isCollapsed) {
    return (
      <div className={`stage-sprite-float collapsed ${className}`.trim()}>
        <button
          type="button"
          className="stage-sprite-pill"
          onClick={handleToggle}
          title="展开角色差分立绘"
        >
          {spriteSrc ? (
            <img src={spriteSrc} alt={charName} className="stage-sprite-mini-img" />
          ) : (
            <CardAvatar
              filename={card?.avatarFile}
              alt={charName}
              className="stage-sprite-mini-img"
            />
          )}
          <span className="stage-sprite-pill-name">{charName}</span>
          <span className="stage-sprite-emotion-chip">{detected.label}</span>
          <ChevronUp size={13} />
        </button>
      </div>
    );
  }

  return (
    <div
      className={`stage-sprite-float expanded ${className}`.trim()}
      style={{ transform: `scale(${scale})`, transformOrigin: 'bottom right' }}
    >
      <div className="stage-sprite-card">
        <div className="stage-sprite-head">
          <div className="stage-sprite-title">
            <Sparkles size={11} />
            <span>{charName}</span>
          </div>
          <div className="stage-sprite-controls">
            <span
              className={`stage-sprite-emotion-chip source-${detected.source}`}
              title={`情绪识别来源: ${detected.source}`}
            >
              {detected.label}
            </span>
            <button
              type="button"
              className="btn-ghost btn-xs"
              onClick={handleToggle}
              title="折叠立绘浮窗"
              aria-label="折叠立绘浮窗"
            >
              <ChevronDown size={13} />
            </button>
          </div>
        </div>

        <div className="stage-sprite-visual">
          {spriteSrc ? (
            <img src={spriteSrc} alt={`${charName} (${detected.label})`} className="stage-sprite-img" />
          ) : (
            <div className="stage-sprite-fallback-wrap">
              <CardAvatar
                filename={card?.avatarFile}
                alt={charName}
                className="stage-sprite-fallback-avatar"
              />
              <span className="stage-sprite-fallback-hint">默认头像（可在舞台设置上传差分立绘）</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export interface StageSettingsPopoverProps {
  open: boolean;
  config: StageConfig;
  onChange: (next: StageConfig) => void;
  onClose: () => void;
}

const SUGGESTED_EMOTION_TAGS = [
  'default',
  'happy',
  'shy',
  'love',
  'angry',
  'sad',
  'surprised',
  'thinking',
];

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });
}

export const StageSettingsPopover: React.FC<StageSettingsPopoverProps> = ({
  open,
  config,
  onChange,
  onClose,
}) => {
  const backdropInputRef = useRef<HTMLInputElement | null>(null);
  const spriteInputRef = useRef<HTMLInputElement | null>(null);
  const [newEmotionKey, setNewEmotionKey] = useState('default');
  const [newSpriteUrl, setNewSpriteUrl] = useState('');
  const [uploadError, setUploadError] = useState<string | null>(null);

  if (!open) return null;

  const handleUploadBackdrop = async (file: File | undefined) => {
    if (!file) return;
    setUploadError(null);
    try {
      const dataUrl = await readFileAsDataUrl(file);
      onChange({
        ...config,
        backdropId: 'custom',
        customBackdropUrl: dataUrl,
      });
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : '背景图读取失败');
    }
  };

  const handleUploadSprite = async (file: File | undefined) => {
    if (!file) return;
    const key = newEmotionKey.trim() || 'default';
    setUploadError(null);
    try {
      const dataUrl = await readFileAsDataUrl(file);
      onChange({
        ...config,
        spriteEnabled: true,
        sprites: {
          ...(config.sprites || {}),
          [key]: dataUrl,
        },
      });
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : '立绘读取失败');
    }
  };

  const handleAddSpriteUrl = () => {
    const key = newEmotionKey.trim() || 'default';
    const url = newSpriteUrl.trim();
    if (!url) return;
    onChange({
      ...config,
      spriteEnabled: true,
      sprites: {
        ...(config.sprites || {}),
        [key]: url,
      },
    });
    setNewSpriteUrl('');
  };

  const handleRemoveSprite = (key: string) => {
    const nextSprites = { ...(config.sprites || {}) };
    delete nextSprites[key];
    onChange({
      ...config,
      sprites: nextSprites,
    });
  };

  const spriteEntries = Object.entries(config.sprites || {});

  return (
    <div className="stage-popover-backdrop" onClick={onClose}>
      <div
        className="stage-settings-popover"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="视觉舞台设置"
      >
        <div className="stage-popover-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Sliders size={15} />
            <span>视觉舞台与氛围设置</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <button
              type="button"
              className="btn-ghost btn-xs"
              onClick={() => onChange({ ...DEFAULT_STAGE_CONFIG })}
              title="恢复默认舞台配置"
            >
              <RotateCcw size={12} />
              重置
            </button>
            <button type="button" className="btn-ghost btn-xs" onClick={onClose} aria-label="关闭">
              <X size={15} />
            </button>
          </div>
        </div>

        <div className="stage-popover-body">
          {uploadError && <div className="stage-error-banner">{uploadError}</div>}

          <div className="stage-section">
            <div className="stage-section-title">
              <span>内置氛围背景</span>
              <span className="stage-section-sub">5 款纯 CSS 沉浸光影</span>
            </div>
            <div className="stage-preset-grid">
              {STAGE_PRESET_BACKDROPS.map((preset) => {
                const active = config.backdropId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    className={`stage-preset-tile ${active ? 'active' : ''}`}
                    onClick={() =>
                      onChange({
                        ...config,
                        backdropId: preset.id,
                      })
                    }
                  >
                    <div
                      className="stage-preset-swatch"
                      style={{ background: preset.swatchBackground }}
                    />
                    <div className="stage-preset-info">
                      <span className="stage-preset-name">{preset.name}</span>
                      <span className="stage-preset-desc">{preset.subtitle}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="stage-section">
            <div className="stage-section-title">
              <span>自定义壁纸</span>
              {config.customBackdropUrl && (
                <button
                  type="button"
                  className="btn-ghost btn-xs"
                  onClick={() =>
                    onChange({
                      ...config,
                      backdropId: 'minimal',
                      customBackdropUrl: '',
                    })
                  }
                >
                  清除壁纸
                </button>
              )}
            </div>
            <div className="stage-upload-row">
              <input
                type="text"
                value={config.customBackdropUrl || ''}
                onChange={(e) =>
                  onChange({
                    ...config,
                    backdropId: e.target.value.trim() ? 'custom' : config.backdropId,
                    customBackdropUrl: e.target.value,
                  })
                }
                placeholder="粘贴图片 URL 或上传本地背景图..."
              />
              <button
                type="button"
                className="btn btn-xs"
                onClick={() => backdropInputRef.current?.click()}
              >
                <Upload size={12} />
                上传图片
              </button>
              <input
                ref={backdropInputRef}
                type="file"
                accept="image/*"
                style={{ display: 'none' }}
                onChange={(e) => {
                  void handleUploadBackdrop(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
            </div>
          </div>

          <div className="stage-section">
            <div className="stage-section-title">
              <span>景深与遮罩调节</span>
            </div>
            <label className="stage-slider-row">
              <span>毛玻璃模糊度</span>
              <input
                type="range"
                min={0}
                max={24}
                step={1}
                value={config.blurPx}
                onChange={(e) =>
                  onChange({ ...config, blurPx: Number(e.target.value) })
                }
              />
              <span className="stage-slider-val">{config.blurPx}px</span>
            </label>
            <label className="stage-slider-row">
              <span>暗化遮罩浓度</span>
              <input
                type="range"
                min={0}
                max={0.85}
                step={0.05}
                value={config.dimOpacity}
                onChange={(e) =>
                  onChange({ ...config, dimOpacity: Number(e.target.value) })
                }
              />
              <span className="stage-slider-val">{Math.round(config.dimOpacity * 100)}%</span>
            </label>
          </div>

          <div className="stage-section">
            <div className="stage-section-title">
              <span>角色情绪差分立绘</span>
              <button
                type="button"
                className={`btn btn-xs ${config.spriteEnabled ? 'btn-primary' : ''}`}
                onClick={() =>
                  onChange({ ...config, spriteEnabled: !config.spriteEnabled })
                }
              >
                {config.spriteEnabled ? <Eye size={12} /> : <EyeOff size={12} />}
                {config.spriteEnabled ? '立绘已开启' : '立绘已隐藏'}
              </button>
            </div>

            {config.spriteEnabled && (
              <label className="stage-slider-row" style={{ marginBottom: 8 }}>
                <span>浮窗缩放比例</span>
                <input
                  type="range"
                  min={0.75}
                  max={1.3}
                  step={0.05}
                  value={config.spriteScale ?? 1}
                  onChange={(e) =>
                    onChange({ ...config, spriteScale: Number(e.target.value) })
                  }
                />
                <span className="stage-slider-val">
                  {Math.round((config.spriteScale ?? 1) * 100)}%
                </span>
              </label>
            )}

            <div className="stage-emotion-chips">
              {SUGGESTED_EMOTION_TAGS.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  className={`stage-emotion-chip ${newEmotionKey === tag ? 'active' : ''}`}
                  onClick={() => setNewEmotionKey(tag)}
                >
                  {tag}
                </button>
              ))}
            </div>

            <div className="stage-sprite-add-row">
              <input
                type="text"
                value={newEmotionKey}
                onChange={(e) => setNewEmotionKey(e.target.value)}
                placeholder="情绪键 (如 happy)"
                style={{ width: 112 }}
              />
              <input
                type="text"
                value={newSpriteUrl}
                onChange={(e) => setNewSpriteUrl(e.target.value)}
                placeholder="立绘 URL 或点击右侧上传..."
                style={{ flex: 1 }}
              />
              <button
                type="button"
                className="btn btn-xs"
                onClick={handleAddSpriteUrl}
                disabled={!newSpriteUrl.trim()}
                title="添加 URL 立绘"
              >
                <Plus size={12} />
              </button>
              <button
                type="button"
                className="btn btn-xs btn-primary"
                onClick={() => spriteInputRef.current?.click()}
                title="上传本地立绘图片"
              >
                <ImageIcon size={12} />
                上传
              </button>
              <input
                ref={spriteInputRef}
                type="file"
                accept="image/*"
                style={{ display: 'none' }}
                onChange={(e) => {
                  void handleUploadSprite(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
            </div>

            {spriteEntries.length === 0 ? (
              <div className="stage-empty-sprites">
                暂未绑定差分立绘，当前将自动使用角色卡头像兜底。
              </div>
            ) : (
              <div className="stage-sprite-list">
                {spriteEntries.map(([emotion, url]) => (
                  <div key={emotion} className="stage-sprite-item">
                    <img src={url} alt={emotion} className="stage-sprite-thumb" />
                    <span className="stage-sprite-key">{emotion}</span>
                    <button
                      type="button"
                      className="btn-ghost btn-xs btn-danger"
                      onClick={() => handleRemoveSprite(emotion)}
                      title="删除此差分立绘"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
