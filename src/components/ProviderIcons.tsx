import React from 'react';
import type { OidcProviderId } from '../types/auth';

interface ProviderIconProps {
  provider: OidcProviderId;
  size?: number;
}

export function ProviderIcon({ provider, size = 18 }: ProviderIconProps) {
  switch (provider) {
    case 'google':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          aria-hidden="true"
          focusable="false"
        >
          <path
            fill="#4285F4"
            d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.3h6.45a5.52 5.52 0 0 1-2.39 3.62v3h3.87c2.26-2.08 3.56-5.15 3.56-8.65z"
          />
          <path
            fill="#34A853"
            d="M12 24c3.24 0 5.95-1.07 7.93-2.91l-3.87-3c-1.07.72-2.45 1.15-4.06 1.15-3.12 0-5.77-2.11-6.72-4.95H1.29v3.1A12 12 0 0 0 12 24z"
          />
          <path
            fill="#FBBC05"
            d="M5.28 14.29A7.19 7.19 0 0 1 4.9 12c0-.79.14-1.57.38-2.29V6.61H1.29a12 12 0 0 0 0 10.78l3.99-3.1z"
          />
          <path
            fill="#EA4335"
            d="M12 4.76c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.29 6.61l3.99 3.1c.95-2.84 3.6-4.95 6.72-4.95z"
          />
        </svg>
      );

    case 'github':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="currentColor"
          aria-hidden="true"
          focusable="false"
        >
          <path d="M12 0.5A12 12 0 0 0 8.21 23.9c.6.11.82-.26.82-.58v-2.03c-3.34.73-4.04-1.61-4.04-1.61-.55-1.39-1.33-1.76-1.33-1.76-1.09-.74.08-.73.08-.73 1.2.09 1.84 1.24 1.84 1.24 1.07 1.83 2.81 1.3 3.49 1 .11-.78.42-1.3.76-1.6-2.67-.3-5.47-1.33-5.47-5.93 0-1.31.47-2.38 1.24-3.22-.12-.3-.54-1.52.12-3.18 0 0 1.01-.32 3.3 1.23a11.5 11.5 0 0 1 6 0c2.29-1.55 3.3-1.23 3.3-1.23.66 1.66.24 2.88.12 3.18.77.84 1.24 1.91 1.24 3.22 0 4.61-2.81 5.63-5.48 5.92.43.37.81 1.1.81 2.22v3.29c0 .32.22.7.83.58A12 12 0 0 0 12 0.5z" />
        </svg>
      );

    case 'apple':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="currentColor"
          aria-hidden="true"
          focusable="false"
        >
          <path d="M16.36 12.74c-.02-2.25 1.84-3.34 1.92-3.39-1.05-1.53-2.68-1.74-3.26-1.76-1.37-.14-2.7.82-3.4.82-.71 0-1.79-.8-2.95-.78-1.5.02-2.9.88-3.67 2.22-1.58 2.74-.4 6.79 1.12 9 .75 1.09 1.64 2.31 2.81 2.27 1.13-.05 1.56-.73 2.93-.73 1.37 0 1.76.73 2.95.7 1.22-.02 1.99-1.1 2.73-2.2.87-1.26 1.22-2.49 1.24-2.55-.03-.01-2.39-.92-2.42-3.6zM14.12 5.95c.62-.76 1.04-1.8.93-2.85-.9.04-2 .6-2.64 1.35-.57.66-1.07 1.73-.94 2.75 1 .08 2.03-.5 2.65-1.25z" />
        </svg>
      );

    case 'meta':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          focusable="false"
        >
          <path
            d="M4.2 15.8c0-2.6 1.6-6.9 4-6.9 1.6 0 2.7 1.4 3.8 3.2 1.1-1.8 2.2-3.2 3.8-3.2 2.4 0 4 4.3 4 6.9 0 1.9-1.1 3.1-2.7 3.1-1.7 0-3-1.4-5.1-4.7-2.1 3.3-3.4 4.7-5.1 4.7-1.6 0-2.7-1.2-2.7-3.1z"
            stroke="#0081FB"
            strokeWidth="2.3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
  }
}
