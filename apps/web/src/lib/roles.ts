/**
 * Whether a member's role makes them a manager: owners and admins adopt, archive, accept risks,
 * change access and change system workflows. better-auth stores a comma-separated list; the API
 * reads it the same way (the strongest role counts).
 */
export const isManager = (role: string | null | undefined) =>
  (role ?? "").split(",").some((part) => {
    const name = part.trim();

    return name === "owner" || name === "admin";
  });
