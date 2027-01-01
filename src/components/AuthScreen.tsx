import React, { useEffect, useState } from 'react';
import {
  Radio,
  ShieldCheck,
  Clock,
  AlertOctagon,
  LogOut,
  ArrowRight,
  Lock,
} from 'lucide-react';
import { api, ApiError } from '../lib/api';
import type { Profile, SystemStatus } from '../shared/types';

interface AuthScreenProps {
  systemStatus: SystemStatus;
  existingProfile?: Profile | null;
  onAuthenticated: (token: string, profile: Profile) => void;
  onLogout?: () => void;
}

type AuthTab = 'login' | 'register' | 'bootstrap';

export function AuthScreen({
  systemStatus,
  existingProfile,
  onAuthenticated,
  onLogout,
}: AuthScreenProps) {
  const [tab, setTab] = useState<AuthTab>(
    systemStatus.initialized ? 'login' : 'bootstrap'
  );
  const [sites, setSites] = useState<
    Array<{ id: string; name: string; code: string; location: string }>
  >([]);
  const [orgName, setOrgName] = useState('Simone Construction Group');

  // Shared form fields
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [employeeId, setEmployeeId] = useState('');
  const [phone, setPhone] = useState('');
  const [companyName, setCompanyName] = useState('Simone Construction Group');
  const [siteId, setSiteId] = useState('');
  const [bootstrapSecret, setBootstrapSecret] = useState('');

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    setTab(systemStatus.initialized ? 'login' : 'bootstrap');
  }, [systemStatus.initialized]);

  useEffect(() => {
    api
      .getPublicSites()
      .then((res) => {
        setSites(res.sites);
        setOrgName(res.organizationName);
        setCompanyName(res.organizationName);
        if (res.sites.length > 0) {
          setSiteId(res.sites[0].id);
        }
      })
      .catch(() => {
        // non-blocking
      });
  }, []);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    setLoading(true);
    try {
      const res = await api.login(email.trim(), password);
      onAuthenticated(res.token, res.profile);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to sign in.');
    } finally {
      setLoading(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    setLoading(true);
    try {
      const res = await api.register({
        fullName: fullName.trim(),
        email: email.trim(),
        password,
        employeeId: employeeId.trim(),
        phone: phone.trim(),
        companyName: companyName.trim(),
        siteId,
      });
      setSuccess(res.message);
      setPassword('');
      setTab('login');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Registration failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleBootstrap = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    setLoading(true);
    try {
      const res = await api.bootstrap({
        fullName: fullName.trim(),
        email: email.trim(),
        password,
        employeeId: employeeId.trim() || 'ADM-001',
        phone: phone.trim(),
        companyName: companyName.trim() || 'Simone Construction Group',
        bootstrapSecret: bootstrapSecret.trim() || undefined,
      });
      onAuthenticated(res.token, res.profile);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Failed to initialize Super Admin account.'
      );
    } finally {
      setLoading(false);
    }
  };

  // Account awaiting approval / suspended / revoked / deactivated gate
  if (existingProfile && existingProfile.status !== 'approved') {
    const isPending = existingProfile.status === 'pending';
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#07101d] px-4 py-12">
        <div className="w-full max-w-lg rounded-xl border border-slate-700/70 bg-[#0d1a2d] p-8">
          <div className="flex items-center gap-3">
            <div
              className={`flex h-12 w-12 items-center justify-center rounded-xl ${
                isPending
                  ? 'bg-amber-500/15 text-amber-400'
                  : 'bg-red-500/15 text-red-400'
              }`}
            >
              {isPending ? (
                <Clock className="h-6 w-6" />
              ) : (
                <AlertOctagon className="h-6 w-6" />
              )}
            </div>
            <div>
              <h1 className="font-display text-xl font-bold text-slate-100">
                {isPending ? 'Account Pending Approval' : 'Channel Access Restricted'}
              </h1>
              <p className="text-sm text-slate-400">
                {existingProfile.fullName} · {existingProfile.employeeId}
              </p>
            </div>
          </div>

          <p className="mt-5 text-sm leading-relaxed text-slate-300">
            {isPending
              ? 'Your registration has been received. An authorized Site Admin or Super Admin must review and approve your profile before you can access construction radio channels.'
              : `Your account status is currently "${existingProfile.status}". Access to push-to-talk channels and real-time voice rooms is blocked server-side.`}
          </p>

          {existingProfile.suspendedReason && (
            <div className="mt-4 rounded-lg border border-red-500/30 bg-red-950/30 px-4 py-3 text-sm text-red-200">
              Reason: {existingProfile.suspendedReason}
            </div>
          )}

          <div className="mt-6 flex items-center justify-between border-t border-slate-800 pt-5 text-xs text-slate-400">
            <span>{existingProfile.companyName}</span>
            <button
              type="button"
              onClick={onLogout}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-slate-700 px-4 py-2 text-sm font-medium text-slate-200 transition-colors hover:bg-slate-800"
            >
              <LogOut className="h-4 w-4" />
              Sign Out
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="grid min-h-screen w-full grid-cols-1 bg-[#07101d] lg:grid-cols-12">
      {/* Left Industrial Hero Column */}
      <div className="relative hidden overflow-hidden lg:col-span-6 lg:flex lg:flex-col lg:justify-between">
        <img
          src="/src/assets/images/auth_hero_site_1798801171805.jpg"
          alt="Illuminated construction site tower cranes at dusk"
          referrerPolicy="no-referrer"
          className="absolute inset-0 h-full w-full object-cover"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-[#050c17] via-[#07101d]/75 to-[#07101d]/60" />

        <div className="relative z-10 flex items-center gap-3 p-10">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-blue-600 text-white">
            <Radio className="h-5 w-5" />
          </div>
          <span className="font-display text-lg font-bold tracking-wide text-white">
            SIMONE 2WAY RADIO
          </span>
        </div>

        <div className="relative z-10 max-w-xl p-10">
          <h1 className="font-display text-4xl font-bold leading-tight text-white">
            One Team. One Channel. Instant Communication.
          </h1>
          <p className="mt-4 text-base leading-relaxed text-slate-300">
            Secure Push-to-Talk coordination built for multi-site construction crews,
            supervisors, and command centers with strict approval workflows and
            server-authoritative floor control.
          </p>

          <div className="mt-8 grid grid-cols-3 gap-6 border-t border-slate-700/60 pt-6 text-sm">
            <div>
              <p className="font-semibold text-white">Role-Gated</p>
              <p className="mt-1 text-xs text-slate-400">
                Admin approval before channel access
              </p>
            </div>
            <div>
              <p className="font-semibold text-white">Floor Control</p>
              <p className="mt-1 text-xs text-slate-400">
                Single speaker lock per channel
              </p>
            </div>
            <div>
              <p className="font-semibold text-white">Hybrid Ready</p>
              <p className="mt-1 text-xs text-slate-400">
                LiveKit SFU &amp; RF gateway adapters
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Right Authentication Panel */}
      <div className="flex flex-col justify-center px-6 py-10 sm:px-10 lg:col-span-6 lg:px-16">
        <div className="mx-auto w-full max-w-md">
          {/* Mobile Brand Mark */}
          <div className="mb-8 flex items-center gap-3 lg:hidden">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-blue-600 text-white">
              <Radio className="h-5 w-5" />
            </div>
            <div>
              <p className="font-display text-lg font-bold tracking-wide text-white">
                SIMONE 2WAY RADIO
              </p>
              <p className="text-xs text-slate-400">
                One Team. One Channel. Instant Communication.
              </p>
            </div>
          </div>

          {!systemStatus.initialized ? (
            <div className="mb-6">
              <p className="text-xs font-medium text-sky-400">First-Run Setup</p>
              <h2 className="mt-1 font-display text-2xl font-bold text-slate-100">
                Create Super Admin Account
              </h2>
              <p className="mt-2 text-sm text-slate-400">
                No administrator has claimed this workspace yet. Set your organization
                Super Admin credentials to unlock the command portal. This setup locks
                permanently once claimed.
              </p>
            </div>
          ) : (
            <div className="mb-6">
              <h2 className="font-display text-2xl font-bold text-slate-100">
                {tab === 'login' ? 'Sign In to Dispatch' : 'Register Personnel'}
              </h2>
              <p className="mt-1.5 text-sm text-slate-400">
                {tab === 'login'
                  ? orgName
                  : 'New accounts remain pending until approved by an authorized administrator.'}
              </p>
            </div>
          )}

          {systemStatus.initialized && (
            <div className="mb-6 flex gap-1 rounded-lg border border-slate-800 bg-[#0b1628] p-1">
              <button
                type="button"
                onClick={() => {
                  setTab('login');
                  setError(null);
                }}
                className={`min-h-[40px] flex-1 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
                  tab === 'login'
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                Sign In
              </button>
              <button
                type="button"
                onClick={() => {
                  setTab('register');
                  setError(null);
                }}
                className={`min-h-[40px] flex-1 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
                  tab === 'register'
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                Request Access
              </button>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="mb-4 rounded-lg border border-red-500/40 bg-red-950/40 px-4 py-3 text-sm text-red-200"
            >
              {error}
            </div>
          )}
          {success && (
            <div
              role="status"
              className="mb-4 rounded-lg border border-emerald-500/40 bg-emerald-950/40 px-4 py-3 text-sm text-emerald-200"
            >
              {success}
            </div>
          )}

          {/* First-Run Bootstrap Form */}
          {!systemStatus.initialized && (
            <form onSubmit={handleBootstrap} className="space-y-4">
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-300">
                  Company / Organization Name
                </label>
                <input
                  type="text"
                  required
                  value={companyName}
                  onChange={(e) => setCompanyName(e.target.value)}
                  placeholder="Simone Construction Group"
                  className="min-h-[44px] w-full rounded-lg border border-slate-700/80 bg-[#0d1a2d] px-3.5 text-sm text-slate-100 placeholder-slate-500 focus:border-blue-500 focus:outline-none"
                />
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-slate-300">
                    Full Name
                  </label>
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Jordan Alvarez"
                    className="min-h-[44px] w-full rounded-lg border border-slate-700/80 bg-[#0d1a2d] px-3.5 text-sm text-slate-100 placeholder-slate-500 focus:border-blue-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-slate-300">
                    Employee ID
                  </label>
                  <input
                    type="text"
                    required
                    value={employeeId}
                    onChange={(e) => setEmployeeId(e.target.value)}
                    placeholder="ADM-001"
                    className="min-h-[44px] w-full rounded-lg border border-slate-700/80 bg-[#0d1a2d] px-3.5 font-mono text-sm text-slate-100 placeholder-slate-500 focus:border-blue-500 focus:outline-none"
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-slate-300">
                    Work Email
                  </label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="admin@company.com"
                    className="min-h-[44px] w-full rounded-lg border border-slate-700/80 bg-[#0d1a2d] px-3.5 text-sm text-slate-100 placeholder-slate-500 focus:border-blue-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-slate-300">
                    Phone Number
                  </label>
                  <input
                    type="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="+1 555 010 2400"
                    className="min-h-[44px] w-full rounded-lg border border-slate-700/80 bg-[#0d1a2d] px-3.5 text-sm text-slate-100 placeholder-slate-500 focus:border-blue-500 focus:outline-none"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-300">
                  Administrator Password (min 8 characters)
                </label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Create a strong password"
                  className="min-h-[44px] w-full rounded-lg border border-slate-700/80 bg-[#0d1a2d] px-3.5 text-sm text-slate-100 placeholder-slate-500 focus:border-blue-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-400">
                  Bootstrap Passcode (only if configured in server environment)
                </label>
                <input
                  type="password"
                  value={bootstrapSecret}
                  onChange={(e) => setBootstrapSecret(e.target.value)}
                  placeholder="Leave blank if unset"
                  className="min-h-[44px] w-full rounded-lg border border-slate-700/60 bg-[#0d1a2d] px-3.5 text-sm text-slate-100 placeholder-slate-600 focus:border-blue-500 focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={loading}
                className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-blue-500 disabled:opacity-60"
              >
                <ShieldCheck className="h-4 w-4" />
                {loading ? 'Initializing...' : 'Initialize Super Admin Workspace'}
              </button>
            </form>
          )}

          {/* Sign In Form */}
          {systemStatus.initialized && tab === 'login' && (
            <form onSubmit={handleLogin} className="space-y-4">
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-300">
                  Email Address
                </label>
                <input
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@company.com"
                  className="min-h-[44px] w-full rounded-lg border border-slate-700/80 bg-[#0d1a2d] px-3.5 text-sm text-slate-100 placeholder-slate-500 focus:border-blue-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-300">
                  Password
                </label>
                <input
                  type="password"
                  required
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your password"
                  className="min-h-[44px] w-full rounded-lg border border-slate-700/80 bg-[#0d1a2d] px-3.5 text-sm text-slate-100 placeholder-slate-500 focus:border-blue-500 focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={loading}
                className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-blue-500 disabled:opacity-60"
              >
                {loading ? 'Verifying...' : 'Sign In'}
                <ArrowRight className="h-4 w-4" />
              </button>
            </form>
          )}

          {/* Personnel Registration Form */}
          {systemStatus.initialized && tab === 'register' && (
            <form onSubmit={handleRegister} className="space-y-3.5">
              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-300">
                    Full Name
                  </label>
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Marcus Reed"
                    className="min-h-[42px] w-full rounded-lg border border-slate-700/80 bg-[#0d1a2d] px-3 text-sm text-slate-100 placeholder-slate-500 focus:border-blue-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-300">
                    Employee ID
                  </label>
                  <input
                    type="text"
                    required
                    value={employeeId}
                    onChange={(e) => setEmployeeId(e.target.value)}
                    placeholder="WRK-1042"
                    className="min-h-[42px] w-full rounded-lg border border-slate-700/80 bg-[#0d1a2d] px-3 font-mono text-sm text-slate-100 placeholder-slate-500 focus:border-blue-500 focus:outline-none"
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-300">
                    Phone Number
                  </label>
                  <input
                    type="tel"
                    required
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="+1 555 204 8810"
                    className="min-h-[42px] w-full rounded-lg border border-slate-700/80 bg-[#0d1a2d] px-3 text-sm text-slate-100 placeholder-slate-500 focus:border-blue-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-300">
                    Company
                  </label>
                  <input
                    type="text"
                    required
                    value={companyName}
                    onChange={(e) => setCompanyName(e.target.value)}
                    placeholder="Contractor or Company"
                    className="min-h-[42px] w-full rounded-lg border border-slate-700/80 bg-[#0d1a2d] px-3 text-sm text-slate-100 placeholder-slate-500 focus:border-blue-500 focus:outline-none"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Assigned Construction Site
                </label>
                <select
                  required
                  value={siteId}
                  onChange={(e) => setSiteId(e.target.value)}
                  className="min-h-[42px] w-full rounded-lg border border-slate-700/80 bg-[#0d1a2d] px-3 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
                >
                  {sites.map((site) => (
                    <option key={site.id} value={site.id}>
                      {site.name} ({site.code})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Email Address
                </label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="worker@company.com"
                  className="min-h-[42px] w-full rounded-lg border border-slate-700/80 bg-[#0d1a2d] px-3 text-sm text-slate-100 placeholder-slate-500 focus:border-blue-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Password (min 8 characters)
                </label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Minimum 8 characters"
                  className="min-h-[42px] w-full rounded-lg border border-slate-700/80 bg-[#0d1a2d] px-3 text-sm text-slate-100 placeholder-slate-500 focus:border-blue-500 focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={loading}
                className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-blue-500 disabled:opacity-60"
              >
                {loading ? 'Submitting...' : 'Submit Registration for Approval'}
              </button>
            </form>
          )}

          <div className="mt-8 flex items-center gap-2 border-t border-slate-800/80 pt-5 text-xs text-slate-500">
            <Lock className="h-3.5 w-3.5 shrink-0" />
            <span>
              Sessions are stored in memory only and validated server-side on every request.
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
