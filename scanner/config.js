// Feste Einstellungen. googleClientId kann auch in der App unter Einstellungen eingetragen werden.
// googleTokenUrl: Supabase-Funktion für die dauerhafte Google-Anmeldung (siehe supabase/functions/google-token).
// Ist sie (noch) nicht eingerichtet, meldet sich die App wie bisher stündlich kurz bei Google an.
window.SCANNER_CONFIG = {
  googleClientId: '84349788271-l7omngcb58oueshf6va4vr1gqbiu4147.apps.googleusercontent.com',
  googleTokenUrl: 'https://uqveppuemduremqnwsgq.supabase.co/functions/v1/google-token',
  supabaseKey: 'sb_publishable_SnUXtBMlqPXCOtCBSfp9xw_0wEC2yJO',
};
