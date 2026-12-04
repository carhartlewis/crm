/**
 * A person's picture: the picture of their member account when they have one, the same image
 * `MemberAvatar` shows. A person who is not a member has none and shows initials.
 */
export function personImage(
  person: { readonly user_id: string | null },
  memberOf: (id: string | null) => { readonly image: string | null } | null,
): string | null {
  return person.user_id ? (memberOf(person.user_id)?.image ?? null) : null;
}
