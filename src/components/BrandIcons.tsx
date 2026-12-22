import React from 'react';

export function GitSyncLogoMark({ className = 'w-9 h-7' }: { className?: string }) {
  return (
    <svg viewBox="0 0 42 30" fill="none" className={className} aria-hidden="true">
      <defs>
        <linearGradient id="gsh-logo-grad" x1="0" y1="0" x2="42" y2="30" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#ec4899" />
          <stop offset="55%" stopColor="#d946ef" />
          <stop offset="100%" stopColor="#a855f7" />
        </linearGradient>
      </defs>
      <path
        d="M2 24L18 4H26V14L14 24H2Z"
        fill="url(#gsh-logo-grad)"
      />
      <path
        d="M22 24L32 14L40 24H22Z"
        fill="url(#gsh-logo-grad)"
        fillOpacity="0.88"
      />
    </svg>
  );
}

export function GitHubMark({ className = 'w-6 h-6' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z"
      />
    </svg>
  );
}

export function GitLabMark({ className = 'w-6 h-6' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <path d="M22.65 14.39L12 22.13 1.35 14.39a.84.84 0 01-.3-.94l1.22-3.78 2.44-7.51A.42.42 0 014.82 2a.43.43 0 01.58 0 .42.42 0 01.11.18l2.44 7.49h8.1l2.44-7.51A.42.42 0 0118.6 2a.43.43 0 01.58 0 .42.42 0 01.11.18l2.44 7.51L23 13.45a.84.84 0 01-.35.94z" fill="#FC6D26" />
      <path d="M12 22.13l4.05-12.46H7.95L12 22.13z" fill="#E24329" />
      <path d="M12 22.13l-4.05-12.46H2.27L12 22.13z" fill="#FC6D26" />
      <path d="M2.27 9.67l-1.22 3.78a.84.84 0 00.3.94L12 22.13 2.27 9.67z" fill="#FCA326" />
      <path d="M12 22.13l4.05-12.46h5.68L12 22.13z" fill="#FC6D26" />
      <path d="M21.73 9.67l1.22 3.78a.84.84 0 01-.3.94L12 22.13l9.73-12.46z" fill="#FCA326" />
    </svg>
  );
}
