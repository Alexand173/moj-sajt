'use client';

import { useState } from 'react';
import { supabase } from '@/lib/supabase';
import Link from 'next/link';
import { getOAuthRedirect, isProviderAvailable, PROVIDER_LABELS } from '@/lib/oauth';
import { syncCurrentUserProfile } from '@/lib/profile-sync-client';

type SocialProvider = 'google' | 'facebook' | 'custom:instagram' | 'custom:tiktok';

export default function RegisterPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [avatarUrl, setAvatarUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const [socialProvider, setSocialProvider] = useState<SocialProvider | null>(null);
  const [message, setMessage] = useState('');

  const handleSocialRegister = async (providerName: SocialProvider) => {
    if (typeof window === 'undefined' || socialProvider) return;

    setSocialProvider(providerName);
    setMessage('');

    try {
      // Instagram and TikTok live in the Supabase dashboard, not in this
      // repository, so their readiness is only knowable at click time. Sending
      // someone to a provider that is not wired up strands them on the
      // provider's own error screen with no way back.
      if (providerName.startsWith('custom:') && !(await isProviderAvailable(providerName))) {
        setMessage(
          `ERROR: ${PROVIDER_LABELS[providerName] ?? 'THIS PROVIDER'} SIGN-IN IS NOT CONNECTED YET — USE GOOGLE, FACEBOOK OR EMAIL.`,
        );
        return;
      }

      const { error } = await supabase.auth.signInWithOAuth({
        provider: providerName,
        options: {
          redirectTo: getOAuthRedirect(),
          // Instagram and TikTok are custom OAuth providers: Supabase has no
          // scope for them, and the request is rejected before the provider can
          // hand back the profile that fills the `profiles` row.
          ...(providerName === 'custom:instagram' ? { scopes: 'user_profile' } : {}),
          ...(providerName === 'custom:tiktok' ? { scopes: 'user.info.basic' } : {}),
          queryParams: providerName === 'google' ? {
            access_type: 'offline',
            prompt: 'select_account',
          } : undefined,
        },
      });

      if (error) {
        setMessage(`ERROR: ${error.message.toUpperCase()}`);
      }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Social registration could not be started.';
      setMessage(`ERROR: ${message.toUpperCase()}`);
    } finally {
      setSocialProvider(null);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setMessage('');

    const redirectTo = getOAuthRedirect();

    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        data: {
          first_name: firstName,
          last_name: lastName,
          avatar_url: avatarUrl || 'https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?auto=format&fit=crop&w=150&h=150',
        },
        emailRedirectTo: redirectTo,
      },
    });

    if (!error && data.session) {
      try {
        await syncCurrentUserProfile();
      } catch (profileError) {
        console.error('PROFILE_SYNC_AFTER_REGISTER_ERROR:', profileError);
      }
    }

    setLoading(false);

    if (error) {
      setMessage(`ERROR: ${error.message.toUpperCase()}`);
    } else {
      setMessage('SUCCESS: CHECK YOUR EMAIL TO CONFIRM REGISTRATION!');
      setEmail('');
      setPassword('');
      setFirstName('');
      setLastName('');
      setAvatarUrl('');
    }
  };

  return (
    <div className="min-h-screen bg-black text-white flex items-center justify-center px-4 font-sans uppercase font-black py-12">
      <div className="max-w-md w-full border-4 border-white p-8 bg-zinc-950 shadow-[8px_8px_0px_0px_rgba(147,51,234,1)]">
        <h2 className="text-3xl font-black tracking-tighter mb-6 text-center border-b-4 border-white pb-4 text-white">
          JOIN THE FEED
        </h2>

        {message && (
          <div role="alert" className="p-3 border-2 border-purple-500 bg-purple-950/50 text-purple-300 text-xs font-bold mb-6 normal-case">
            {message}
          </div>
        )}

        <div className="grid grid-cols-2 gap-3 mb-6">
          <button
            onClick={() => handleSocialRegister('google')}
            disabled={loading || socialProvider !== null}
            aria-busy={socialProvider === 'google'}
            type="button"
            className="py-2.5 border-2 border-zinc-800 bg-zinc-900 hover:border-white hover:bg-zinc-800 transition text-xs font-bold tracking-tight text-center text-white disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {socialProvider === 'google' ? 'OPENING...' : 'GOOGLE'}
          </button>
          <button
            onClick={() => handleSocialRegister('facebook')}
            disabled={loading || socialProvider !== null}
            aria-busy={socialProvider === 'facebook'}
            type="button"
            className="py-2.5 border-2 border-zinc-800 bg-zinc-900 hover:border-white hover:bg-zinc-800 transition text-xs font-bold tracking-tight text-center text-white disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {socialProvider === 'facebook' ? 'OPENING...' : 'FACEBOOK'}
          </button>
          <button
            onClick={() => handleSocialRegister('custom:instagram')}
            disabled={loading || socialProvider !== null}
            aria-busy={socialProvider === 'custom:instagram'}
            type="button"
            className="py-2.5 border-2 border-zinc-800 bg-zinc-900 hover:border-white hover:bg-zinc-800 transition text-xs font-bold tracking-tight text-center text-white disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {socialProvider === 'custom:instagram' ? 'OPENING...' : 'INSTAGRAM'}
          </button>
          <button
            onClick={() => handleSocialRegister('custom:tiktok')}
            disabled={loading || socialProvider !== null}
            aria-busy={socialProvider === 'custom:tiktok'}
            type="button"
            className="py-2.5 border-2 border-zinc-800 bg-zinc-900 hover:border-white hover:bg-zinc-800 transition text-xs font-bold tracking-tight text-center text-white disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {socialProvider === 'custom:tiktok' ? 'OPENING...' : 'TIKTOK'}
          </button>
        </div>

        <div className="flex items-center text-center text-zinc-500 text-[10px] tracking-widest mb-6">
          <div className="flex-1 h-[2px] bg-zinc-800"></div>
          <span className="px-3 font-bold">OR ENTER DETAILS MANUALLY</span>
          <div className="flex-1 h-[2px] bg-zinc-800"></div>
        </div>

        <form onSubmit={handleRegister} className="space-y-4 text-left">
          <div>
            <label className="block text-xs font-bold mb-1 text-zinc-400">FIRST NAME</label>
            <input
              type="text"
              required
              value={firstName}
              onChange={(e) => setFirstName(e.target.value)}
              className="w-full p-2 border-2 border-zinc-800 bg-zinc-900 focus:border-purple-500 focus:outline-none text-sm font-medium normal-case text-white"
            />
          </div>
          <div>
            <label className="block text-xs font-bold mb-1 text-zinc-400">LAST NAME</label>
            <input
              type="text"
              required
              value={lastName}
              onChange={(e) => setLastName(e.target.value)}
              className="w-full p-2 border-2 border-zinc-800 bg-zinc-900 focus:border-purple-500 focus:outline-none text-sm font-medium normal-case text-white"
            />
          </div>
          <div>
            <label className="block text-xs font-bold mb-1 text-zinc-400">AVATAR URL (OPTIONAL)</label>
            <input
              type="url"
              placeholder="https://..."
              value={avatarUrl}
              onChange={(e) => setAvatarUrl(e.target.value)}
              className="w-full p-2 border-2 border-zinc-800 bg-zinc-900 focus:border-purple-500 focus:outline-none text-sm font-medium normal-case text-white"
            />
          </div>
          <div>
            <label className="block text-xs font-bold mb-1 text-zinc-400">EMAIL ADDRESS</label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full p-2 border-2 border-zinc-800 bg-zinc-900 focus:border-purple-500 focus:outline-none text-sm font-medium normal-case text-white"
            />
          </div>
          <div>
            <label className="block text-xs font-bold mb-1 text-zinc-400">PASSWORD</label>
            <input
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full p-2 border-2 border-zinc-800 bg-zinc-900 focus:border-purple-500 focus:outline-none text-sm font-medium normal-case text-white"
            />
          </div>
          <button
            type="submit"
            disabled={loading || socialProvider !== null}
            className="w-full py-3 bg-purple-600 text-white border-2 border-white hover:bg-white hover:text-black transition duration-300 font-bold disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {loading ? 'CREATING ACCOUNT...' : 'REGISTER'}
          </button>
        </form>

        <p className="text-center text-xs mt-6 text-zinc-400">
          ALREADY REGISTERED?{' '}
          <Link href="/login" className="underline hover:text-purple-500 text-white">
            LOG IN HERE
          </Link>
        </p>
      </div>
    </div>
  );
}
