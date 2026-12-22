# Supabase account setup

The page uses Supabase Auth for login and `public.profiles` for usernames and roles. Login names map to internal Auth emails ending in `@visitors.jmok.invalid`. Tournament teams, fixtures, scores, and stopwatch state are stored in `public.tournament_state`.

## 1. Set up the database

Run [`setup.sql`](./setup.sql) in the Supabase SQL Editor. It creates the profile sync trigger and RLS policies. Authenticated users can read tournament state; only admins can write it. Only the server-side function can create, edit, or delete accounts and roles.

## 2. Create the first admin

For the initial admin, create and confirm an Auth user with email `admin@visitors.jmok.invalid` and a password of at least 6 characters. Then run:

```sql
update public.profiles
set username = 'admin', role = 'admin'
where id = (
  select id from auth.users
where lower(email) = lower('admin@visitors.jmok.invalid')
);
```

Sign in with username `admin` and the password you set. In **Pengaturan → Manajemen Pengguna → Edit** on the admin row, you can change the username and password. Leave Password empty to keep the current password; a new password must have at least 6 characters. This also updates the Auth email mapping, so the admin can sign in using the new username instead of the original email.

If the existing admin was created with a real email, sign in once using that email, then edit the admin row as described above. The account management Edge Function must be deployed for edits to work.

## 3. Deploy account management

From the project directory, deploy the Edge Function with the Supabase CLI. It handles admin and visitor account creation, edits, and deletion. It also prevents removing the active or last admin:

```powershell
supabase login
supabase link --project-ref kgohiolufsabjmrevcif
supabase functions deploy manage-visitors
```

The function uses Supabase's `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` server environment variables. Never put the service-role key in the website or share it in chat.

## Notes

- The Supabase URL and publishable key in `index.html` are client-side values. Keep RLS enabled.
- Existing browser-only tournament data is not automatically migrated. The first admin sign-in initializes the shared Supabase state from the current browser's data.
- Visitor accounts created before this change existed only in the browser and cannot be migrated as Supabase users from their stored hashes. Recreate those accounts from Pengaturan.
- Run the site over HTTPS or localhost so the Supabase Auth session can be stored reliably.
