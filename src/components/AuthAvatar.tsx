import React, { useState } from 'react';
import { User } from 'lucide-react';
import { getUserInitials, type AuthenticatedUser } from '../types/auth';

interface AuthAvatarProps {
  user: AuthenticatedUser | null;
  size?: 'sm' | 'md';
}

export const AuthAvatar = React.memo(function AuthAvatar({
  user,
  size = 'sm',
}: AuthAvatarProps) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const avatarUrl = user?.avatarUrl ?? null;
  const showImage = Boolean(avatarUrl && failedUrl !== avatarUrl);
  const iconSize = size === 'md' ? 22 : 18;

  if (showImage && avatarUrl) {
    return (
      <img
        className={`auth-avatar-img auth-avatar-img--${size}`}
        src={avatarUrl}
        alt=""
        referrerPolicy="no-referrer"
        onError={() => setFailedUrl(avatarUrl)}
      />
    );
  }

  if (user) {
    const initials = getUserInitials(user);
    if (initials) {
      return (
        <span
          className={`auth-avatar-initials auth-avatar-initials--${size}`}
          aria-hidden="true"
        >
          {initials}
        </span>
      );
    }
  }

  return <User size={iconSize} aria-hidden="true" />;
});

AuthAvatar.displayName = 'AuthAvatar';
