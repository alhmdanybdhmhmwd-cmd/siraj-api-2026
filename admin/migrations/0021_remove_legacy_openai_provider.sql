-- Remove the retired OpenAI-compatible provider credential store.
-- Gemini and Groq credentials remain in admin_ai_provider_credentials.
DROP TABLE IF EXISTS admin_ai_provider_secrets;
