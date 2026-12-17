// Public settings for the browser. Only the PUBLISHABLE key goes here.
// Never put the secret key (sb_secret_...) in any file the browser loads.
window.BRIXINE_CONFIG = {
  supabaseUrl: 'https://upxgheddxpznckyvvjnv.supabase.co',
  supabaseKey: 'sb_publishable_QCpGv8db80qoVtIou_ECAg_gE9dGfHi',
  planBucket: 'plans',
  maxFileMB: 25,
  // Where the plan API (server/) runs. On the live site: the Render service. Elsewhere (local dev with
  // `python server/app.py`) the same site. If the API can't be reached, the Lab hides the plan workspace.
  apiBase: '', // Set the production origin only after verifying the Render service in our workspace.
  contactEmail: '' // e.g. 'hello@brixine.in' — shown in the footer when set
};
