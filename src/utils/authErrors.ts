/** Supabase Auth error message formatting.
 * Maps Supabase JavaScript errors to user-friendly messages.
 */

/** Extract a user-friendly message from a Supabase Auth error. */
export function formatSupabaseError(error: unknown): string {
  const err = error as { message?: string; status?: number; code?: string };

  if (!err) return "An unexpected error occurred.";

  const msg = (err.message ?? "").toLowerCase();

  // Authentication/credential errors
  if (msg.includes("invalid login credentials") || msg.includes("wrong password")) {
    return "Invalid email or password. Please try again.";
  }

  if (msg.includes("email not confirmed") || msg.includes("email unverified")) {
    return "Please confirm your email address before signing in.";
  }

  if (msg.includes("too many requests") || msg.includes("rate limit")) {
    return "Too many attempts. Please wait a moment and try again.";
  }

  if (msg.includes("user already registered") || msg.includes("email already")) {
    return "An account with that email already exists. Try signing in instead.";
  }

  if (msg.includes("weak password")) {
    return "Password should be at least 6 characters.";
  }

  if (msg.includes("email is invalid")) {
    return "Please enter a valid email address.";
  }

  // Account management errors
  if (msg.includes("user not found")) {
    return "No account found with that email address.";
  }

  // General fallback with the raw message
  if (err.message) {
    return err.message;
  }

  return "An authentication error occurred. Please try again.";
}