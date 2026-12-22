import { redirect } from 'next/navigation';

// Sign-in is Microsoft-only and accounts are created by an admin (Settings ›
// User Management › Invite user), so there is nothing to register here.
export default function RegisterPage() {
  redirect('/auth/login');
}
