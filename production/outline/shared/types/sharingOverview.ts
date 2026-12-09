export type SharingRole = "manage" | "edit" | "view";

export type WebPublication =
  | "document"
  | "parent"
  | "collection"
  | "unpublished"
  | "blocked"
  | "restricted";

export type WebPublicationFilter = "all" | "published" | "unpublished";

export const individualSharingScope = "individual";

export interface SharingDocumentTotals extends Record<SharingRole, number> {
  published: number;
  hasIndividualDocuments: boolean;
}

export type SharingSource =
  | "workspace"
  | "workspaceAdmin"
  | "creator"
  | "document"
  | "parent"
  | "collection"
  | "collectionGrant";

export interface SharingCollection {
  id: string;
  name: string;
  path: string;
  icon: string | null;
  color: string | null;
  isPrivate: boolean;
  canOpen: boolean;
  canInspectPermissions: boolean;
  permissionReadOnly: boolean;
}

export interface SharingOverviewTarget {
  id: string;
  title: string;
  path: string;
  /** Original creator's display name in the permission management view. */
  creatorName?: string | null;
  workspaceAccess: SharingRole | "none" | "restricted";
  publication: WebPublication;
  counts: Record<SharingRole, number> | null;
}

export interface SharingOverviewRow extends SharingOverviewTarget {
  collectionName: string | null;
  draft: boolean;
  canOpen?: boolean;
  permissionReadOnly?: boolean;
  hierarchy?: {
    parentId: string;
    parentTitle: string;
    ancestorLines: boolean[];
    continues: boolean;
  };
}

export interface SharingOverviewMember {
  id: string;
  name: string;
  source: SharingSource;
  groupName?: string;
}
