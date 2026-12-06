import type { OhlcvCandle } from '../agent/types.ts';

interface SparklineProps {
  candles: OhlcvCandle[];
  fallbackUsed: boolean;
}

export function OhlcvSparkline({ candles, fallbackUsed }: SparklineProps) {
  if (fallbackUsed || candles.length < 2) {
    return (
      <div className="sparkline-empty" title="OHLCV unavailable; using cited ticker fallback">
        <span>{fallbackUsed ? '1h ticker fallback' : 'thin OHLCV'}</span>
      </div>
    );
  }

  const width = 128;
  const height = 36;
  const pad = 3;
  const closes = candles.map((c) => c.close);
  const min = Math.min(...closes);
  const max = Math.max(...closes);
  const range = max - min || max * 0.01 || 1;

  const points = closes.map((val, idx) => {
    const x = pad + (idx / (closes.length - 1)) * (width - pad * 2);
    const y = height - pad - ((val - min) / range) * (height - pad * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  const isUp = closes[closes.length - 1] >= closes[0];
  const stroke = isUp ? '#10b981' : '#f43f5e';
  const fill = isUp ? 'rgba(16, 185, 129, 0.14)' : 'rgba(244, 63, 94, 0.14)';
  const areaPoints = `${pad},${height - pad} ${points.join(' ')} ${width - pad},${height - pad}`;

  return (
    <svg
      className="sparkline-svg"
      viewBox={`0 0 ${width} ${height}`}
      width={width}
      height={height}
      role="img"
      aria-label={`5m OHLCV trend (${candles.length} candles)`}
    >
      <polygon points={areaPoints} fill={fill} />
      <polyline
        fill="none"
        stroke={stroke}
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={points.join(' ')}
      />
    </svg>
  );
}
