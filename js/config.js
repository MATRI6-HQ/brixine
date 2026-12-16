// Public settings for the browser. Only the PUBLISHABLE key goes here.
// Never put the secret key (sb_secret_...) in any file the browser loads.
window.BRIXINE_CONFIG = {
  supabaseUrl: 'https://upxgheddxpznckyvvjnv.supabase.co',
  supabaseKey: 'sb_publishable_QCpGv8db80qoVtIou_ECAg_gE9dGfHi',
  planBucket: 'plans',
  maxFileMB: 25,
  apiBase: '', // where server/app.py runs; '' = same site. e.g. 'https://api.brixine.matri6.com'
  contactEmail: '' // e.g. 'hello@brixine.in' — shown in the footer when set
};
