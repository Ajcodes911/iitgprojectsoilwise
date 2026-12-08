import React, { useState } from 'react';
import {
  ArrowLeft,
  Cloud,
  KeyRound,
  Mail,
  ShieldCheck,
  Sparkles,
  Sprout,
  User,
} from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { maskEmail } from '../../lib/validation';
import { SoilwiseMark } from '../ui/BotanicalArtwork';
import { Button, Card, InlineAlert } from '../ui/Primitives';

interface AuthPageProps {
  onBackToLanding: () => void;
  onEnterDemoMode: () => void;
  onAuthSuccess: (user: { uid: string; email: string; displayName: string }) => void;
}

type AuthTab = 'signin' | 'signup' | 'magiclink';

export function AuthPage({
  onBackToLanding,
  onEnterDemoMode,
  onAuthSuccess,
}: AuthPageProps) {
  const [tab, setTab] = useState<AuthTab>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    const cleanEmail = email.trim();
    if (!cleanEmail || !password) {
      setErrorMsg('Please enter both your email/Gmail address and password.');
      return;
    }

    setLoading(true);
    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email: cleanEmail,
        password,
      });

      if (error) {
        if (error.message.toLowerCase().includes('email not confirmed')) {
          setErrorMsg(
            'Your email is not yet confirmed. Please check your inbox for the verification link, or use the Magic Link option below.',
          );
        } else if (error.message.toLowerCase().includes('invalid login credentials')) {
          setErrorMsg(
            'Invalid email or password. Please verify your credentials or try Magic Link sign-in.',
          );
        } else {
          setErrorMsg('Unable to sign in with those credentials. Please try again.');
        }
        return;
      }

      if (data?.user) {
        onAuthSuccess({
          uid: data.user.id,
          email: data.user.email || cleanEmail,
          displayName:
            data.user.user_metadata?.full_name ||
            data.user.user_metadata?.name ||
            cleanEmail.split('@')[0] ||
            'Farmer',
        });
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to sign in. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleSignUp = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    const cleanEmail = email.trim();
    if (!cleanEmail) {
      setErrorMsg('Please enter your email/Gmail address.');
      return;
    }
    if (password.length < 8) {
      setErrorMsg('Password must be at least 8 characters for account security.');
      return;
    }

    setLoading(true);
    try {
      const { data, error } = await supabase.auth.signUp({
        email: cleanEmail,
        password,
        options: {
          data: {
            full_name: fullName.trim() || cleanEmail.split('@')[0],
          },
        },
      });

      if (error) {
        setErrorMsg('Could not create account with these details. Please verify your email or try signing in.');
        return;
      }

      if (data?.session && data.user) {
        onAuthSuccess({
          uid: data.user.id,
          email: data.user.email || cleanEmail,
          displayName: fullName.trim() || cleanEmail.split('@')[0] || 'Farmer',
        });
      } else if (data?.user) {
        setSuccessMsg(
          `Account created for ${maskEmail(cleanEmail) || 'your email'}! Please check your inbox for a verification link, then sign in.`,
        );
        setTab('signin');
      }
    } catch {
      setErrorMsg('Unable to create your account right now. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleMagicLink = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    const cleanEmail = email.trim();
    if (!cleanEmail) {
      setErrorMsg('Please enter your email/Gmail address.');
      return;
    }

    setLoading(true);
    try {
      const { error } = await supabase.auth.signInWithOtp({
        email: cleanEmail,
        options: {
          emailRedirectTo: window.location.origin,
        },
      });

      if (error) {
        setErrorMsg('Unable to send magic sign-in link right now. Please wait a moment and try again.');
        return;
      }

      setSuccessMsg(
        `Magic sign-in link sent to ${maskEmail(cleanEmail) || 'your email'}! Check your inbox (or spam) and click the link to sign in.`,
      );
    } catch {
      setErrorMsg('Unable to send magic link right now.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#FAF8F3] flex flex-col justify-center px-4 py-8">
      <div className="max-w-md w-full mx-auto space-y-6">
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={onBackToLanding}
            className="inline-flex items-center gap-1.5 text-sm font-medium text-[#48534B] hover:text-[#1B4332] cursor-pointer"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            <span>Back to home</span>
          </button>

          <div className="flex items-center gap-2">
            <SoilwiseMark className="h-6 w-6" />
            <span className="font-display text-lg font-semibold text-[#1B4332]">
              Soilwise
            </span>
          </div>
        </div>

        <Card padding="lg" className="space-y-5">
          <div className="space-y-1.5">
            <h1 className="font-display text-2xl font-semibold text-[#1C241E]">
              {tab === 'signup'
                ? 'Create your farmer account'
                : tab === 'magiclink'
                  ? 'Sign in with Magic Link'
                  : 'Sign in to your farmer account'}
            </h1>
          </div>

          <div className="bg-[#F5F2EA] border border-[#DED8CB] rounded-xl p-3.5 space-y-1.5 text-xs text-[#3D4A40]">
            <div className="flex items-center gap-2 font-medium text-[#1B4332]">
              <Cloud className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Cloud Sync &amp; Account Storage</span>
            </div>
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 shrink-0 text-[#4A7C59]" aria-hidden="true" />
              <span>Sign in with your Gmail or email to open and save your private account.</span>
            </div>
          </div>

          {errorMsg && <InlineAlert tone="error">{errorMsg}</InlineAlert>}
          {successMsg && <InlineAlert tone="success">{successMsg}</InlineAlert>}

          {/* Mode Switcher Tabs */}
          <div className="flex rounded-xl bg-[#EAE5D9] p-1 gap-1 text-xs font-semibold">
            <button
              type="button"
              onClick={() => {
                setTab('signin');
                setErrorMsg(null);
                setSuccessMsg(null);
              }}
              className={`flex-1 py-1.5 px-3 rounded-lg text-center cursor-pointer transition-all ${
                tab === 'signin'
                  ? 'bg-white text-[#1B4332] shadow-xs'
                  : 'text-[#48534B] hover:text-[#1C241E]'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                setTab('signup');
                setErrorMsg(null);
                setSuccessMsg(null);
              }}
              className={`flex-1 py-1.5 px-3 rounded-lg text-center cursor-pointer transition-all ${
                tab === 'signup'
                  ? 'bg-white text-[#1B4332] shadow-xs'
                  : 'text-[#48534B] hover:text-[#1C241E]'
              }`}
            >
              Create Account
            </button>
            <button
              type="button"
              onClick={() => {
                setTab('magiclink');
                setErrorMsg(null);
                setSuccessMsg(null);
              }}
              className={`flex-1 py-1.5 px-3 rounded-lg text-center cursor-pointer transition-all ${
                tab === 'magiclink'
                  ? 'bg-white text-[#1B4332] shadow-xs'
                  : 'text-[#48534B] hover:text-[#1C241E]'
              }`}
            >
              Magic Link
            </button>
          </div>

          {/* Sign In Form */}
          {tab === 'signin' && (
            <form onSubmit={handleSignIn} className="space-y-4">
              <div className="space-y-1">
                <label
                  htmlFor="signin-email"
                  className="block text-xs font-medium text-[#1C241E]"
                >
                  Gmail or Email address
                </label>
                <div className="relative">
                  <Mail
                    className="absolute left-3 top-2.5 h-4 w-4 text-[#646F67]"
                    aria-hidden="true"
                  />
                  <input
                    id="signin-email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@gmail.com"
                    className="w-full bg-white border border-[#DED8CB] rounded-xl pl-9 pr-3 py-2 text-sm text-[#1C241E] focus:outline-none focus:border-[#1B4332]"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="signin-password"
                    className="block text-xs font-medium text-[#1C241E]"
                  >
                    Password
                  </label>
                  <button
                    type="button"
                    onClick={() => setTab('magiclink')}
                    className="text-xs text-[#1B4332] hover:underline cursor-pointer"
                  >
                    Forgot or no password?
                  </button>
                </div>
                <div className="relative">
                  <KeyRound
                    className="absolute left-3 top-2.5 h-4 w-4 text-[#646F67]"
                    aria-hidden="true"
                  />
                  <input
                    id="signin-password"
                    type="password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full bg-white border border-[#DED8CB] rounded-xl pl-9 pr-3 py-2 text-sm text-[#1C241E] focus:outline-none focus:border-[#1B4332]"
                  />
                </div>
              </div>

              <Button type="submit" className="w-full" size="lg" loading={loading}>
                Sign In to Private Account
              </Button>
            </form>
          )}

          {/* Sign Up Form */}
          {tab === 'signup' && (
            <form onSubmit={handleSignUp} className="space-y-4">
              <div className="space-y-1">
                <label
                  htmlFor="signup-name"
                  className="block text-xs font-medium text-[#1C241E]"
                >
                  Full name or Farm name
                </label>
                <div className="relative">
                  <User
                    className="absolute left-3 top-2.5 h-4 w-4 text-[#646F67]"
                    aria-hidden="true"
                  />
                  <input
                    id="signup-name"
                    type="text"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="e.g. John Doe / Green Acres"
                    className="w-full bg-white border border-[#DED8CB] rounded-xl pl-9 pr-3 py-2 text-sm text-[#1C241E] focus:outline-none focus:border-[#1B4332]"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="signup-email"
                  className="block text-xs font-medium text-[#1C241E]"
                >
                  Gmail or Email address
                </label>
                <div className="relative">
                  <Mail
                    className="absolute left-3 top-2.5 h-4 w-4 text-[#646F67]"
                    aria-hidden="true"
                  />
                  <input
                    id="signup-email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@gmail.com"
                    className="w-full bg-white border border-[#DED8CB] rounded-xl pl-9 pr-3 py-2 text-sm text-[#1C241E] focus:outline-none focus:border-[#1B4332]"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="signup-password"
                  className="block text-xs font-medium text-[#1C241E]"
                >
                  Password (min 8 characters)
                </label>
                <div className="relative">
                  <KeyRound
                    className="absolute left-3 top-2.5 h-4 w-4 text-[#646F67]"
                    aria-hidden="true"
                  />
                  <input
                    id="signup-password"
                    type="password"
                    required
                    minLength={8}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="At least 8 characters"
                    className="w-full bg-white border border-[#DED8CB] rounded-xl pl-9 pr-3 py-2 text-sm text-[#1C241E] focus:outline-none focus:border-[#1B4332]"
                  />
                </div>
              </div>

              <Button type="submit" className="w-full" size="lg" loading={loading}>
                Create Account &amp; Save My Farms
              </Button>
            </form>
          )}

          {/* Magic Link Form */}
          {tab === 'magiclink' && (
            <form onSubmit={handleMagicLink} className="space-y-4">
              <div className="space-y-1">
                <label
                  htmlFor="magic-email"
                  className="block text-xs font-medium text-[#1C241E]"
                >
                  Gmail or Email address
                </label>
                <div className="relative">
                  <Mail
                    className="absolute left-3 top-2.5 h-4 w-4 text-[#646F67]"
                    aria-hidden="true"
                  />
                  <input
                    id="magic-email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@gmail.com"
                    className="w-full bg-white border border-[#DED8CB] rounded-xl pl-9 pr-3 py-2 text-sm text-[#1C241E] focus:outline-none focus:border-[#1B4332]"
                  />
                </div>
                <p className="text-[11px] text-[#646F67]">
                  We&apos;ll send a secure one-click sign-in link to your Gmail. No password required.
                </p>
              </div>

              <Button type="submit" className="w-full" size="lg" loading={loading}>
                <Sparkles className="h-4 w-4 mr-1.5" aria-hidden="true" />
                Send Magic Link to Gmail
              </Button>
            </form>
          )}

          <div className="pt-4 border-t border-[#1B4332]/12 space-y-2.5">
            <p className="text-xs font-medium text-[#48534B] flex items-center gap-1.5">
              <Sprout className="h-3.5 w-3.5 text-[#4A7C59]" aria-hidden="true" />
              <span>Want to explore first without signing in?</span>
            </p>
            <Button
              variant="secondary"
              className="w-full"
              onClick={onEnterDemoMode}
            >
              Continue in Local Demo Mode
            </Button>
            <p className="text-[11px] text-[#646F67] leading-snug">
              Demo Mode includes sample farms saved in your local browser storage.
            </p>
          </div>
        </Card>
      </div>
    </div>
  );
}
