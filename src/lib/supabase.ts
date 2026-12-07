import { createClient } from '@supabase/supabase-js';

const supabaseUrl = 'https://yhvtpandqrcozididsjl.supabase.co';
const supabaseAnonKey = 'sb_publishable_afEZwEdf5oMZiwIX08ku3Q_IcSoygK0';

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
});
