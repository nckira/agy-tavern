import React, { useEffect, useState } from 'react';
import { bridgeClient } from '../bridge/mcpBridge.ts';

interface CardAvatarProps {
  filename?: string;
  alt: string;
  className: string;
}

export const CardAvatar: React.FC<CardAvatarProps> = ({ filename, alt, className }) => {
  const directUrl = bridgeClient.getAssetUrl(filename);
  const [src, setSrc] = useState<string | undefined>(directUrl);
  const [triedRpc, setTriedRpc] = useState(false);

  useEffect(() => {
    setSrc(bridgeClient.getAssetUrl(filename));
    setTriedRpc(false);
  }, [filename]);

  if (!src && filename && !triedRpc) {
    // Trigger RPC fetch lazily if there is no direct loopback URL
    void bridgeClient.getAssetDataUrl(filename).then((dataUrl) => {
      setTriedRpc(true);
      if (dataUrl) setSrc(dataUrl);
    });
  }

  if (!src) {
    return (
      <div
        className={className}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontWeight: 700,
        }}
      >
        {(alt || '?').slice(0, 1)}
      </div>
    );
  }

  return (
    <img
      className={className}
      src={src}
      alt={alt}
      onError={() => {
        if (!triedRpc && filename) {
          setTriedRpc(true);
          void bridgeClient.getAssetDataUrl(filename).then((dataUrl) => {
            setSrc(dataUrl || undefined);
          });
        } else {
          setSrc(undefined);
        }
      }}
    />
  );
};
