import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

type AccountRole = "admin" | "visitor";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};

function respond(status: number, body: Record<string, string>) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}

function isAccountRole(role: unknown): role is AccountRole {
  return role === "admin" || role === "visitor";
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function isDuplicateError(message: string) {
  const normalized = message.toLowerCase();
  return normalized.includes("duplicate") || normalized.includes("already");
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (request.method !== "POST") {
    return respond(405, { error: "Method not allowed." });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const authorization = request.headers.get("Authorization");
  if (!supabaseUrl || !serviceRoleKey) {
    return respond(500, { error: "Supabase function secrets are not configured." });
  }
  if (!authorization || !authorization.startsWith("Bearer ")) {
    return respond(401, { error: "Sign in as an admin first." });
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const accessToken = authorization.slice("Bearer ".length);
  const { data: userResult, error: authError } = await supabase.auth.getUser(accessToken);
  if (authError || !userResult.user) {
    return respond(401, { error: "Your session is invalid or expired." });
  }

  const { data: actor, error: actorError } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", userResult.user.id)
    .maybeSingle();
  if (actorError) {
    return respond(500, { error: "Could not verify the account role." });
  }
  if (actor?.role !== "admin") {
    return respond(403, { error: "Only admins can manage accounts." });
  }

  let parsedBody: unknown;
  try {
    parsedBody = await request.json();
  } catch {
    return respond(400, { error: "Request body must be valid JSON." });
  }
  if (!parsedBody || typeof parsedBody !== "object" || Array.isArray(parsedBody)) {
    return respond(400, { error: "Request body must be a JSON object." });
  }
  const body = parsedBody as Record<string, unknown>;

  if (body.action === "create") {
    const username = typeof body.username === "string"
      ? body.username.trim().toLocaleLowerCase("id")
      : "";
    const role = body.role === undefined ? "visitor" : body.role;
    if (!/^[a-z0-9._-]{3,24}$/.test(username)) {
      return respond(400, { error: "Username must be 3–24 letters, numbers, dots, underscores, or hyphens." });
    }
    if (!isAccountRole(role)) {
      return respond(400, { error: "Role must be admin or visitor." });
    }
    if (typeof body.password !== "string" || body.password.length < 6 || body.password.length > 128) {
      return respond(400, { error: "Password must contain 6–128 characters." });
    }

    const { data: matchingProfiles, error: duplicateCheckError } = await supabase
      .from("profiles")
      .select("id")
      .ilike("username", username.replace(/_/g, "\\_"))
      .limit(1);
    if (duplicateCheckError) {
      return respond(500, { error: "Could not check whether the username is available." });
    }
    if (matchingProfiles.length > 0) {
      return respond(409, { error: "Username tersebut sudah digunakan." });
    }

    const email = `${username}@visitors.jmok.invalid`;
    const { data: created, error: createError } = await supabase.auth.admin.createUser({
      email,
      password: body.password,
      email_confirm: true,
      user_metadata: { username, role },
    });
    if (createError) {
      const duplicate = isDuplicateError(createError.message);
      return respond(duplicate ? 409 : 400, {
        error: duplicate
          ? "Username tersebut sudah digunakan."
          : "Auth gagal membuat akun. Pastikan trigger profiles aktif: " + createError.message,
      });
    }
    if (!created.user) {
      return respond(500, { error: "Auth berhasil dipanggil tetapi user tidak dikembalikan." });
    }

    const { data: createdProfile, error: profileError } = await supabase
      .from("profiles")
      .update({ username, role })
      .eq("id", created.user.id)
      .select("id")
      .maybeSingle();
    if (profileError || !createdProfile) {
      const { error: rollbackError } = await supabase.auth.admin.deleteUser(created.user.id);
      if (rollbackError) console.error("Could not roll back a user without a profile.", rollbackError);
      return respond(500, { error: "Profil akun gagal dibuat: " + (profileError ? profileError.message : "Profile trigger returned no row.") });
    }
    return respond(201, { message: "Account created." });
  }

  if (body.action === "update") {
    const id = body.id;
    const username = typeof body.username === "string"
      ? body.username.trim().toLocaleLowerCase("id")
      : "";
    const role = body.role;
    const password = body.password;
    if (!isUuid(id)) return respond(400, { error: "A valid account ID is required." });
    if (!/^[a-z0-9._-]{3,24}$/.test(username)) {
      return respond(400, { error: "Username must be 3–24 letters, numbers, dots, underscores, or hyphens." });
    }
    if (!isAccountRole(role)) return respond(400, { error: "Role must be admin or visitor." });
    if (password !== undefined &&
        (typeof password !== "string" || password.length < 6 || password.length > 128)) {
      return respond(400, { error: "A new password must contain 6–128 characters." });
    }
    const { data: matchingProfiles, error: duplicateCheckError } = await supabase
      .from("profiles")
      .select("id")
      .neq("id", id)
      .ilike("username", username.replace(/_/g, "\\_"))
      .limit(1);
    if (duplicateCheckError) {
      return respond(500, { error: "Could not check whether the username is available." });
    }
    if (matchingProfiles.length > 0) {
      return respond(409, { error: "Username tersebut sudah digunakan." });
    }

    const { data: target, error: targetError } = await supabase
      .from("profiles")
      .select("username, role")
      .eq("id", id)
      .maybeSingle();
    if (targetError) return respond(500, { error: "Could not read the target profile." });
    if (!target || !isAccountRole(target.role)) return respond(404, { error: "Account not found." });
    if (id === userResult.user.id && role !== "admin") {
      return respond(403, { error: "You cannot remove your own admin role." });
    }

    if (target.role === "admin" && role !== "admin") {
      const { count, error: countError } = await supabase
        .from("profiles")
        .select("id", { count: "exact", head: true })
        .eq("role", "admin");
      if (countError) return respond(500, { error: "Could not verify the number of admins." });
      if ((count || 0) <= 1) return respond(409, { error: "The last admin cannot be changed to visitor." });
    }

    const { data: authTarget, error: authTargetError } = await supabase.auth.admin.getUserById(id);
    if (authTargetError || !authTarget.user) {
      return respond(404, { error: "Auth account not found." });
    }
    const syntheticEmail = `${username}@visitors.jmok.invalid`;
    const currentEmail = authTarget.user.email || "";
    // The app accepts usernames at login and maps them to this internal email
    // for every account, including admins originally created with a real email.
    const nextEmail = syntheticEmail;

    const { error: profileUpdateError } = await supabase
      .from("profiles")
      .update({ username, role })
      .eq("id", id);
    if (profileUpdateError) {
      return respond(isDuplicateError(profileUpdateError.message) ? 409 : 500, {
        error: isDuplicateError(profileUpdateError.message)
          ? "Username tersebut sudah digunakan."
          : "Profil gagal diperbarui: " + profileUpdateError.message,
      });
    }

    const authChanges: {
      email?: string;
      email_confirm?: boolean;
      password?: string;
      user_metadata: Record<string, unknown>;
    } = { user_metadata: { username, role } };
    if (nextEmail !== currentEmail) {
      authChanges.email = nextEmail;
      authChanges.email_confirm = true;
    }
    if (typeof password === "string") authChanges.password = password;

    const { error: authUpdateError } = await supabase.auth.admin.updateUserById(id, authChanges);
    if (authUpdateError) {
      const { error: rollbackError } = await supabase
        .from("profiles")
        .update({ username: target.username, role: target.role })
        .eq("id", id);
      if (rollbackError) console.error("Could not roll back a profile after Auth update failed.", rollbackError);
      return respond(400, { error: "Auth account gagal diperbarui: " + authUpdateError.message });
    }
    return respond(200, { message: "Account updated." });
  }

  if (body.action === "delete") {
    const id = body.id;
    if (!isUuid(id)) return respond(400, { error: "A valid account ID is required." });
    if (id === userResult.user.id) return respond(403, { error: "You cannot delete the account you are using." });

    const { data: target, error: targetError } = await supabase
      .from("profiles")
      .select("role")
      .eq("id", id)
      .maybeSingle();
    if (targetError) return respond(500, { error: "Could not verify the target account." });
    if (!target || !isAccountRole(target.role)) return respond(404, { error: "Account not found." });

    if (target.role === "admin") {
      const { count, error: countError } = await supabase
        .from("profiles")
        .select("id", { count: "exact", head: true })
        .eq("role", "admin");
      if (countError) return respond(500, { error: "Could not verify the number of admins." });
      if ((count || 0) <= 1) return respond(409, { error: "The last admin account cannot be deleted." });
    }

    const { error: deleteError } = await supabase.auth.admin.deleteUser(id);
    if (deleteError) {
      return respond(500, { error: "Could not delete the Auth account: " + deleteError.message });
    }
    return respond(200, { message: "Account deleted." });
  }

  return respond(400, { error: "Action must be create, update, or delete." });
});
