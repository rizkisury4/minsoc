import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};

function respond(status: number, body: Record<string, string>) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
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

  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", userResult.user.id)
    .maybeSingle();
  if (profileError) {
    return respond(500, { error: "Could not verify the account role." });
  }
  if (profile?.role !== "admin") {
    return respond(403, { error: "Only admins can manage visitor accounts." });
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
    if (!/^[a-z0-9._-]{3,24}$/.test(username)) {
      return respond(400, { error: "Username must be 3–24 letters, numbers, dots, underscores, or hyphens." });
    }
    if (typeof body.password !== "string" || body.password.length < 6 || body.password.length > 128) {
      return respond(400, { error: "Password must contain 6–128 characters." });
    }

    const email = `${username}@visitors.jmok.invalid`;
    const { error: createError } = await supabase.auth.admin.createUser({
      email,
      password: body.password,
      email_confirm: true,
      user_metadata: { username },
    });
    if (createError) {
      const duplicate = createError.message.toLowerCase().includes("already") ||
        createError.message.toLowerCase().includes("duplicate");
      return respond(duplicate ? 409 : 400, {
        error: duplicate ? "Username tersebut sudah digunakan." : createError.message,
      });
    }
    return respond(201, { message: "Visitor account created." });
  }

  if (body.action === "delete") {
    const id = typeof body.id === "string" ? body.id : "";
    if (!id || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
      return respond(400, { error: "A valid account ID is required." });
    }
    const { data: target, error: targetError } = await supabase
      .from("profiles")
      .select("role")
      .eq("id", id)
      .maybeSingle();
    if (targetError) {
      return respond(500, { error: "Could not verify the target account." });
    }
    if (!target || target.role !== "visitor") {
      return respond(404, { error: "Visitor account not found." });
    }

    const { error: deleteError } = await supabase.auth.admin.deleteUser(id);
    if (deleteError) {
      return respond(500, { error: "Could not delete the Auth account: " + deleteError.message });
    }
    return respond(200, { message: "Visitor account deleted." });
  }

  return respond(400, { error: "Action must be create or delete." });
});
