import React from 'react';

export interface UnslopIconProps {
  name: string;
  size?: number;
  color?: string;
  className?: string;
}

/**
 * Clean Monoline & Duotone Enterprise Medical Vector SVG Icon Suite (UnslopIcons)
 * Zero emojis — sharp vector icons matching DAWAYA palette (#0D1F38, #138866, #0097A7, #CFD29D).
 */
export function UnslopIcon({
  name,
  size = 18,
  color = 'currentColor',
  className = '',
}: UnslopIconProps) {
  const n = (name || '').toLowerCase();

  switch (n) {
    case 'shield':
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24"fill="none"stroke={color} strokeWidth="2"strokeLinecap="round"strokeLinejoin="round"aria-hidden="true">
          <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
        </svg>
      );
    case 'user':
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24"fill="none"stroke={color} strokeWidth="2"strokeLinecap="round"strokeLinejoin="round"aria-hidden="true">
          <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/>
          <circle cx="12"cy="7"r="4"/>
        </svg>
      );
    case 'users':
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24"fill="none"stroke={color} strokeWidth="2"strokeLinecap="round"strokeLinejoin="round"aria-hidden="true">
          <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/>
          <circle cx="9"cy="7"r="4"/>
          <path d="M23 21v-2a4 4 0 0 0-3-3.87"/>
          <path d="M16 3.13a4 4 0 0 1 0 7.75"/>
        </svg>
      );
    case 'check':
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24"fill="none"stroke={color} strokeWidth="2.4"strokeLinecap="round"strokeLinejoin="round"aria-hidden="true">
          <polyline points="20 6 9 17 4 12"/>
        </svg>
      );
    case 'trash':
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24"fill="none"stroke={color} strokeWidth="2"strokeLinecap="round"strokeLinejoin="round"aria-hidden="true">
          <polyline points="3 6 5 6 21 6"/>
          <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
        </svg>
      );
    case 'eye':
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24"fill="none"stroke={color} strokeWidth="2"strokeLinecap="round"strokeLinejoin="round"aria-hidden="true">
          <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
          <circle cx="12"cy="12"r="3"/>
        </svg>
      );
    case 'pill':
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24"fill="none"stroke={color} strokeWidth="2"strokeLinecap="round"strokeLinejoin="round"aria-hidden="true">
          <path d="m10.5 20.5 10-10a4.95 4.95 0 1 0-7-7l-10 10a4.95 4.95 0 1 0 7 7Z"/>
          <path d="m8.5 8.5 7 7"/>
        </svg>
      );
    case 'hospital':
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24"fill="none"stroke={color} strokeWidth="2"strokeLinecap="round"strokeLinejoin="round"aria-hidden="true">
          <rect x="3"y="3"width="18"height="18"rx="3"/>
          <path d="M12 8v8M8 12h8"/>
        </svg>
      );
    case 'building':
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24"fill="none"stroke={color} strokeWidth="2"strokeLinecap="round"strokeLinejoin="round"aria-hidden="true">
          <rect width="16"height="20"x="4"y="2"rx="2"/>
          <path d="M9 22v-4h6v4"/>
          <path d="M8 6h.01M16 6h.01M12 6h.01M12 10h.01M12 14h.01M16 10h.01M16 14h.01M8 10h.01M8 14h.01"/>
        </svg>
      );
    case 'package':
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24"fill="none"stroke={color} strokeWidth="2"strokeLinecap="round"strokeLinejoin="round"aria-hidden="true">
          <path d="m16.5 9.4-9-5.19M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/>
          <polyline points="3.27 6.96 12 12.01 20.73 6.96"/>
          <line x1="12"y1="22.08"x2="12"y2="12"/>
        </svg>
      );
    case 'cart':
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24"fill="none"stroke={color} strokeWidth="2"strokeLinecap="round"strokeLinejoin="round"aria-hidden="true">
          <circle cx="8"cy="21"r="1"/>
          <circle cx="19"cy="21"r="1"/>
          <path d="M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12"/>
        </svg>
      );
    case 'truck':
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24"fill="none"stroke={color} strokeWidth="2"strokeLinecap="round"strokeLinejoin="round"aria-hidden="true">
          <path d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2"/>
          <path d="M15 18H9"/>
          <path d="M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.624l-3.48-4.35A1 1 0 0 0 17.52 8H14"/>
          <circle cx="17"cy="18"r="2"/>
          <circle cx="7"cy="18"r="2"/>
        </svg>
      );
    case 'map_pin':
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24"fill="none"stroke={color} strokeWidth="2"strokeLinecap="round"strokeLinejoin="round"aria-hidden="true">
          <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/>
          <circle cx="12"cy="10"r="3"/>
        </svg>
      );
    case 'phone':
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24"fill="none"stroke={color} strokeWidth="2"strokeLinecap="round"strokeLinejoin="round"aria-hidden="true">
          <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/>
        </svg>
      );
    case 'chat':
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24"fill="none"stroke={color} strokeWidth="2"strokeLinecap="round"strokeLinejoin="round"aria-hidden="true">
          <path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>
        </svg>
      );
    case 'send':
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24"fill="none"stroke={color} strokeWidth="2"strokeLinecap="round"strokeLinejoin="round"aria-hidden="true">
          <path d="m22 2-7 20-4-9-9-4Z"/>
          <path d="M22 2 11 13"/>
        </svg>
      );
    case 'calc':
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24"fill="none"stroke={color} strokeWidth="2"strokeLinecap="round"strokeLinejoin="round"aria-hidden="true">
          <rect width="16"height="20"x="4"y="2"rx="2"/>
          <line x1="8"x2="16"y1="6"y2="6"/>
          <line x1="16"x2="16"y1="14"y2="18"/>
          <path d="M16 10h.01M12 10h.01M8 10h.01M12 14h.01M8 14h.01M12 18h.01M8 18h.01"/>
        </svg>
      );
    case 'tag':
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24"fill="none"stroke={color} strokeWidth="2"strokeLinecap="round"strokeLinejoin="round"aria-hidden="true">
          <path d="M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z"/>
          <circle cx="7.5"cy="7.5"r=".5"fill={color} />
        </svg>
      );
    case 'undo':
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24"fill="none"stroke={color} strokeWidth="2"strokeLinecap="round"strokeLinejoin="round"aria-hidden="true">
          <path d="M3 7v6h6"/>
          <path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"/>
        </svg>
      );
    case 'bell':
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24"fill="none"stroke={color} strokeWidth="2"strokeLinecap="round"strokeLinejoin="round"aria-hidden="true">
          <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/>
          <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>
        </svg>
      );
    case 'lock':
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24"fill="none"stroke={color} strokeWidth="2"strokeLinecap="round"strokeLinejoin="round"aria-hidden="true">
          <rect width="18"height="11"x="3"y="11"rx="2"/>
          <path d="M7 11V7a5 5 0 0 1 10 0v4"/>
        </svg>
      );
    case 'barcode':
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24"fill="none"stroke={color} strokeWidth="2"strokeLinecap="round"strokeLinejoin="round"aria-hidden="true">
          <path d="M3 5v14M8 5v14M12 5v14M17 5v14M21 5v14"/>
        </svg>
      );
    case 'camera':
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24"fill="none"stroke={color} strokeWidth="2"strokeLinecap="round"strokeLinejoin="round"aria-hidden="true">
          <path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/>
          <circle cx="12"cy="13"r="3"/>
        </svg>
      );
    case 'refresh':
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24"fill="none"stroke={color} strokeWidth="2"strokeLinecap="round"strokeLinejoin="round"aria-hidden="true">
          <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/>
          <path d="M21 3v5h-5"/>
        </svg>
      );
    case 'settings':
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24"fill="none"stroke={color} strokeWidth="2"strokeLinecap="round"strokeLinejoin="round"aria-hidden="true">
          <circle cx="12"cy="12"r="3"/>
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>
        </svg>
      );
    case 'search':
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24"fill="none"stroke={color} strokeWidth="2.2"strokeLinecap="round"strokeLinejoin="round"aria-hidden="true">
          <circle cx="11"cy="11"r="8"/>
          <path d="m21 21-4.3-4.3"/>
        </svg>
      );
    case 'book':
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24"fill="none"stroke={color} strokeWidth="2"strokeLinecap="round"strokeLinejoin="round"aria-hidden="true">
          <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/>
          <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>
        </svg>
      );
    case 'cpu':
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24"fill="none"stroke={color} strokeWidth="2"strokeLinecap="round"strokeLinejoin="round"aria-hidden="true">
          <rect x="4"y="4"width="16"height="16"rx="2"/>
          <rect x="9"y="9"width="6"height="6"/>
          <path d="M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 14h3M1 9h3M1 14h3"/>
        </svg>
      );
    case 'flask':
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24"fill="none"stroke={color} strokeWidth="2"strokeLinecap="round"strokeLinejoin="round"aria-hidden="true">
          <path d="M10 2v7.31L4.72 18.55A2 2 0 0 0 6.46 21.5h11.08a2 2 0 0 0 1.74-2.95L14 9.31V2"/>
          <path d="M8.5 2h7M7 16h10"/>
        </svg>
      );
    case 'filetext':
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24"fill="none"stroke={color} strokeWidth="2"strokeLinecap="round"strokeLinejoin="round"aria-hidden="true">
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
          <polyline points="14 2 14 8 20 8"/>
          <line x1="16"y1="13"x2="8"y2="13"/>
          <line x1="16"y1="17"x2="8"y2="17"/>
        </svg>
      );
    case 'clipboard':
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24"fill="none"stroke={color} strokeWidth="2"strokeLinecap="round"strokeLinejoin="round"aria-hidden="true">
          <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/>
          <rect x="8"y="2"width="8"height="4"rx="1"ry="1"/>
        </svg>
      );
    case 'chart':
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24"fill="none"stroke={color} strokeWidth="2"strokeLinecap="round"strokeLinejoin="round"aria-hidden="true">
          <line x1="18"y1="20"x2="18"y2="10"/>
          <line x1="12"y1="20"x2="12"y2="4"/>
          <line x1="6"y1="20"x2="6"y2="14"/>
        </svg>
      );
    case 'activity':
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24"fill="none"stroke={color} strokeWidth="2"strokeLinecap="round"strokeLinejoin="round"aria-hidden="true">
          <polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/>
        </svg>
      );
    case 'award':
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24"fill="none"stroke={color} strokeWidth="2"strokeLinecap="round"strokeLinejoin="round"aria-hidden="true">
          <circle cx="12"cy="8"r="6"/>
          <path d="M15.477 12.89 17 22l-5-3-5 3 1.523-9.11"/>
        </svg>
      );
    default:
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24"fill="none"stroke={color} strokeWidth="2"strokeLinecap="round"strokeLinejoin="round"aria-hidden="true">
          <circle cx="12"cy="12"r="9"/>
          <path d="M12 8v4l3 3"/>
        </svg>
      );
  }
}

export default UnslopIcon;
