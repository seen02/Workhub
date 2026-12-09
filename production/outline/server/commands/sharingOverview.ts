import { Op, type WhereOptions } from "sequelize";
import type {
  SharingCollection,
  SharingOverviewMember,
  SharingDocumentTotals,
  SharingOverviewRow,
  SharingOverviewTarget,
  SharingRole,
  WebPublication,
  WebPublicationFilter,
} from "@shared/types/sharingOverview";
import { individualSharingScope } from "@shared/types/sharingOverview";
import { CollectionPermission, DocumentPermission } from "@shared/types";
import type { NavigationNode } from "@shared/types";
import { AuthorizationError, NotFoundError } from "@server/errors";
import { Collection, Document, Share, User } from "@server/models";
import type { GroupMembership, UserMembership } from "@server/models";
import { authorize, can } from "@server/policies";

const activeDocuments = {
  archivedAt: null,
  template: false,
  sourceMetadata: { trial: { [Op.is]: null } },
} as const;

const rolePermissions = {
  manage: DocumentPermission.Admin,
  edit: DocumentPermission.ReadWrite,
  view: DocumentPermission.Read,
};

interface Memberships {
  memberships: UserMembership[];
  groupMemberships: GroupMembership[];
}

interface SharingPageOptions {
  collectionId?: string;
  publication: WebPublicationFilter;
  offset: number;
  limit: number;
}

interface RosterPage {
  role: SharingRole;
  offset: number;
  limit: number;
}

type MemberSource = Pick<SharingOverviewMember, "source" | "groupName">;
const emptyMemberships: Memberships = { memberships: [], groupMemberships: [] };

const isWebPublished = (state?: WebPublication) =>
  state === "document" || state === "parent" || state === "collection";

/**
 * List collections available in the permission management picker.
 *
 * @param actor the authenticated requester.
 * @returns the IDs and display metadata of eligible collections.
 */
export async function getCollectionSharingScope(actor: User) {
  const visibleCollections = await loadSharingCollections(actor);
  const documentOnlyIds = visibleCollections
    .filter((collection) => !canInspectCollection(actor, collection))
    .map(({ id }) => id);
  const documentOnlyRows = documentOnlyIds.length
    ? await loadManagedDocuments(actor, [], { collectionId: documentOnlyIds })
    : [];
  const collectionsWithDocuments = new Set(
    documentOnlyRows.map(({ collectionId }) => collectionId)
  );
  const collections = visibleCollections.filter(
    (collection) =>
      canInspectCollection(actor, collection) ||
      collectionsWithDocuments.has(collection.id)
  );
  return {
    data: collections.map(({ id }) => id),
    collections: collections.map(
      (collection): SharingCollection => ({
        id: collection.id,
        name: collection.name,
        path: collection.path,
        icon: collection.icon ?? null,
        color: collection.color ?? null,
        isPrivate: collection.isPrivate,
        canOpen: !!can(actor, "readDocument", collection),
        canInspectPermissions: canInspectCollection(actor, collection),
        permissionReadOnly:
          actor.isAdmin && !can(actor, "manageUsers", collection),
      })
    ),
  };
}

/**
 * Count eligible documents by web publication and effective permission.
 *
 * @param actor the authenticated requester.
 * @param collectionId the selected collection, or undefined for the full scope.
 * @returns document counts across all pages of that scope.
 */
export async function getDocumentSharingTotals(
  actor: User,
  collectionId?: string
): Promise<SharingDocumentTotals> {
  const collection = collectionId
    ? await loadSharingCollection(actor, collectionId, true)
    : null;
  const collections = collection
    ? [collection]
    : await loadSharingCollections(actor);
  const documents = collection
    ? await loadCollectionDocuments(actor, collection)
    : await loadManagedDocuments(actor, collections);
  const visibleIds = new Set(collections.map(({ id }) => id));
  const totals: SharingDocumentTotals = {
    published: 0,
    manage: 0,
    edit: 0,
    view: 0,
    hasIndividualDocuments:
      !collection &&
      documents.some(({ collectionId: id }) => !visibleIds.has(id ?? "")),
  };
  const inspectable = actor.isAdmin
    ? documents
    : documents.filter((document) => canInspect(actor, document));
  const [publications, users] = await Promise.all([
    getPublications(
      actor,
      documents,
      !!can(actor, "listShares", actor.team),
      collection
    ),
    inspectable.length ? loadUsers(actor, false) : [],
  ]);
  totals.published = documents.filter(({ id }) =>
    isWebPublished(publications.get(id))
  ).length;

  const roles = Object.keys(rolePermissions) as SharingRole[];
  const rolesByCollection = new Map<string, SharingRole[]>();

  // Chunk the membership queries to bound the size of the hydrated grants.
  const batchSize = 200;
  for (let offset = 0; offset < inspectable.length; offset += batchSize) {
    const grants = await loadGrants(
      actor,
      inspectable.slice(offset, offset + batchSize)
    );
    for (const grant of grants.values()) {
      const { document, collection } = grant;
      // Active published documents without direct or inherited grants use
      // only their collection's permissions.
      const collectionId =
        document.isActive &&
        !document.isDraft &&
        !document.memberships.length &&
        !document.groupMemberships.length
          ? collection?.id
          : undefined;
      let presentRoles = collectionId
        ? rolesByCollection.get(collectionId)
        : undefined;

      if (!presentRoles) {
        const { counts } = evaluateDocumentMembers(grant, users, "presence");
        presentRoles = roles.filter((role) => counts[role] > 0);
        if (collectionId) {
          rolesByCollection.set(collectionId, presentRoles);
        }
      }
      for (const role of presentRoles) {
        totals[role]++;
      }
    }
  }
  return totals;
}

/**
 * Summarize sharing for the current user's documents or a readable collection.
 *
 * @param actor the authenticated creator.
 * @param options the optional collection, publication filter and page bounds.
 * @returns authorized rows and whether another page is available.
 */
export async function listSharingOverview(
  actor: User,
  { collectionId, publication, offset, limit }: SharingPageOptions
) {
  const individual = collectionId === individualSharingScope;
  const collection =
    collectionId && !individual
      ? await loadSharingCollection(actor, collectionId, true)
      : null;
  const pageInDatabase = !collectionId && publication === "all";
  const createdWhere = collectionId
    ? null
    : {
        ...activeDocuments,
        teamId: actor.teamId,
        ...(await createdDocumentScope(actor)),
      };
  const maySeePublication = !!can(actor, "listShares", actor.team);

  // Collection order and publication filters are applied before paging.
  const candidates = createdWhere
    ? await Document.scope("withoutContent").findAll({
        where: createdWhere,
        attributes: ["id", "collectionId", "publishedAt"],
        order: [
          ["updatedAt", "DESC"],
          ["id", "ASC"],
        ],
        ...(pageInDatabase ? { offset, limit: limit + 1 } : {}),
      })
    : collection
      ? await loadCollectionDocuments(actor, collection)
      : await loadIndividualDocuments(actor);
  const tree = collection
    ? collectionDocumentOrder(collection, candidates)
    : undefined;
  const publications = await getPublications(
    actor,
    candidates,
    maySeePublication,
    collection
  );
  const matching = (tree?.ordered ?? candidates).filter((document) => {
    const state = publications.get(document.id);
    return (
      publication === "all" ||
      (state !== "restricted" &&
        (publication === "published"
          ? isWebPublished(state)
          : !isWebPublished(state)))
    );
  });
  const start = pageInDatabase ? 0 : offset;
  const paged = matching.slice(start, start + limit);
  const pageIds = paged.map(({ id }) => id);
  if (!pageIds.length) {
    return { data: [], hasMore: false };
  }

  const documents = createdWhere
    ? await Document.scope([
        "withoutContent",
        { method: ["withMembership", actor.id] },
      ]).findAll({ where: { ...createdWhere, id: pageIds } })
    : paged;
  const workspaceAudit = !!collectionId && actor.isAdmin;
  const readable = workspaceAudit
    ? documents
    : documents.filter((document) => can(actor, "read", document));
  const byId = new Map(readable.map((document) => [document.id, document]));
  const inspectable = workspaceAudit
    ? readable
    : readable.filter((document) => canInspect(actor, document));
  const [grants, users, creatorNames] = await Promise.all([
    inspectable.length
      ? loadGrants(actor, inspectable)
      : new Map<string, Grants>(),
    inspectable.length ? loadUsers(actor, false) : [],
    collectionId
      ? loadCreatorNames(
          actor,
          readable.map(({ createdById }) => createdById)
        )
      : undefined,
  ]);

  const data: SharingOverviewRow[] = pageIds.flatMap((id) => {
    const document = byId.get(id);
    if (!document) {
      return [];
    }
    const grant = grants.get(id);
    const maySeeCollection =
      !document.collection || can(actor, "read", document.collection);
    return [
      {
        id,
        title: document.title,
        path: document.path,
        ...(creatorNames && {
          creatorName: creatorNames.get(document.createdById) ?? null,
        }),
        collectionName: maySeeCollection
          ? (document.collection?.name ?? null)
          : null,
        draft: document.isDraft,
        ...(workspaceAudit && {
          canOpen: !!can(actor, "read", document),
          permissionReadOnly: !can(actor, "manageUsers", document),
        }),
        hierarchy: tree?.hierarchy.get(id),
        workspaceAccess: maySeeCollection
          ? workspaceAccess(document.collection?.permission)
          : "restricted",
        publication: publications.get(id) ?? "unpublished",
        counts: grant ? evaluateDocumentMembers(grant, users).counts : null,
      },
    ];
  });

  return { data, hasMore: matching.length > start + limit };
}

/**
 * List people whose highest effective permission matches the selected role.
 *
 * @param actor the authenticated user requesting the roster.
 * @param id the document ID.
 * @param role the selected permission.
 * @param offset the first result to return.
 * @param limit the maximum results to return.
 * @param collectionId the selected collection when browsing its documents.
 * @returns the authorized page and its total.
 */
export async function listSharingMembers(
  actor: User,
  id: string,
  role: SharingRole,
  offset: number,
  limit: number,
  collectionId?: string
) {
  const individual = collectionId === individualSharingScope;
  const collection =
    collectionId && !individual
      ? await loadSharingCollection(actor, collectionId)
      : null;
  const excludedIds = individual
    ? (await loadSharingCollections(actor)).map(({ id }) => id)
    : [];
  const document = await Document.scope([
    "withoutContent",
    {
      method: ["withMembership", actor.id],
    },
  ]).findOne({
    where: {
      ...activeDocuments,
      id,
      teamId: actor.teamId,
      ...(collectionId
        ? !actor.isAdmin && { publishedAt: { [Op.ne]: null } }
        : { createdById: actor.id }),
      ...(collection && { collectionId: collection.id }),
    },
  });
  if (
    !document ||
    (document.collectionId && excludedIds.includes(document.collectionId))
  ) {
    throw NotFoundError();
  }
  authorize(actor, "listUsers", actor.team);
  if (!collectionId || !actor.isAdmin) {
    if (collectionId && actor.id !== document.createdById) {
      authorize(actor, "manageUsers", document);
    }
    authorize(actor, "update", document);
    if (document.collectionId) {
      authorize(actor, "read", document.collection);
    }
  }
  const [grants, users] = await Promise.all([
    loadGrants(actor, [document]),
    loadUsers(actor, true),
  ]);
  const grant = grants.get(id);
  if (!grant) {
    throw NotFoundError();
  }
  const { members, counts } = evaluateDocumentMembers(grant, users, {
    role,
    offset,
    limit,
  });
  return { data: members, total: counts[role] };
}

/**
 * Summarize collection-wide permissions and anonymous web publication.
 *
 * @param actor the authenticated requester.
 * @param id the collection ID.
 * @returns the collection's sharing summary.
 */
export async function getCollectionSharingOverview(
  actor: User,
  id: string
): Promise<SharingOverviewTarget> {
  const collection = await loadManagedCollection(actor, id);
  const [{ counts }, shares, creatorNames] = await Promise.all([
    loadCollectionMembers(actor, id),
    Share.getPublicSharesForCollectionIds(actor.teamId, id),
    loadCreatorNames(actor, [collection.createdById]),
  ]);
  return {
    id,
    title: collection.name,
    path: collection.path,
    creatorName: creatorNames.get(collection.createdById) ?? null,
    workspaceAccess: workspaceAccess(collection.permission),
    publication: !shares.length
      ? "unpublished"
      : actor.team.sharing && !actor.team.suspendedAt && collection.sharing
        ? "collection"
        : "blocked",
    counts,
  };
}

/**
 * List people with a selected effective permission on the collection.
 *
 * @param actor the authenticated requester.
 * @param id the collection ID.
 * @param page the role and roster pagination.
 * @returns the authorized roster page and its total.
 */
export async function listCollectionSharingMembers(
  actor: User,
  id: string,
  page: RosterPage
) {
  await loadManagedCollection(actor, id);
  const { counts, members } = await loadCollectionMembers(actor, id, page);
  return { data: members, total: counts[page.role] };
}

async function loadManagedCollection(actor: User, id: string) {
  const collection = await loadSharingCollection(actor, id);
  if (!canInspectCollection(actor, collection)) {
    throw AuthorizationError();
  }
  return collection;
}

function canInspectCollection(actor: User, collection: Collection) {
  return (
    actor.isAdmin ||
    actor.id === collection.createdById ||
    !!can(actor, "manageUsers", collection)
  );
}

async function loadSharingCollection(
  actor: User,
  id: string,
  includeDocumentStructure = false
) {
  authorize(actor, "listUsers", actor.team);
  const collection = await Collection.findByPk(id, {
    userId: actor.id,
    includeDocumentStructure,
  });
  if (!collection?.isActive || collection.teamId !== actor.teamId) {
    throw NotFoundError();
  }
  authorize(actor, "read", collection);
  if (!actor.isAdmin) {
    authorize(actor, "readDocument", collection);
  }
  return collection;
}

async function loadSharingCollections(actor: User) {
  authorize(actor, "listUsers", actor.team);
  const collections = await Collection.scope([
    "defaultScope",
    { method: ["withMembership", actor.id] },
  ]).findAll({
    where: { teamId: actor.teamId, archivedAt: null },
    order: [
      ["index", "ASC"],
      ["updatedAt", "DESC"],
      ["id", "ASC"],
    ],
  });
  if (actor.isAdmin) {
    return collections;
  }
  return collections.filter(
    (collection) =>
      can(actor, "read", collection) && can(actor, "readDocument", collection)
  );
}

async function loadCollectionDocuments(actor: User, collection: Collection) {
  const documents = await loadManagedDocuments(actor, [collection], {
    collectionId: collection.id,
  });
  if (!documents.length && !canInspectCollection(actor, collection)) {
    throw AuthorizationError();
  }
  return documents;
}

async function loadIndividualDocuments(actor: User) {
  const visibleIds = (await loadSharingCollections(actor)).map(({ id }) => id);
  return loadManagedDocuments(
    actor,
    [],
    visibleIds.length
      ? {
          [Op.or]: [
            { collectionId: null },
            { collectionId: { [Op.notIn]: visibleIds } },
          ],
        }
      : {}
  );
}

async function loadManagedDocuments(
  actor: User,
  collections: Collection[],
  scope: WhereOptions<Document> = {}
) {
  const managedIds = collections
    .filter((collection) => canInspectCollection(actor, collection))
    .map(({ id }) => id);
  const access = actor.isAdmin
    ? {}
    : {
        [Op.or]: [
          { createdById: actor.id },
          {
            id: await Document.membershipDocumentIds(actor.id, {
              skipCache: true,
            }),
          },
          { collectionId: managedIds },
        ],
      };
  const documents = await Document.scope([
    "withoutContent",
    { method: ["withMembership", actor.id] },
  ]).findAll({
    where: {
      ...activeDocuments,
      teamId: actor.teamId,
      ...(!actor.isAdmin && { publishedAt: { [Op.ne]: null } }),
      [Op.and]: [scope, access],
    },
    attributes: [
      "id",
      "collectionId",
      "publishedAt",
      "title",
      "parentDocumentId",
      "teamId",
      "createdById",
      "archivedAt",
      "deletedAt",
      "urlId",
    ],
    order: [
      ["updatedAt", "DESC"],
      ["id", "ASC"],
    ],
  });
  if (actor.isAdmin) {
    return documents;
  }
  return documents.filter(
    (document) =>
      can(actor, "read", document) &&
      (actor.id === document.createdById || can(actor, "manageUsers", document))
  );
}

function collectionDocumentOrder(
  collection: Collection,
  documents: Document[]
) {
  const nodes = indexParents(collection.toNavigationNode().children);
  const order = new Map(
    Array.from(nodes.keys(), (id, position) => [id, position])
  );
  const byId = new Map(documents.map((document) => [document.id, document]));
  const children = new Map<string | null, Document[]>();
  for (const document of documents) {
    const parentId =
      document.parentDocumentId && byId.has(document.parentDocumentId)
        ? document.parentDocumentId
        : null;
    const siblings = children.get(parentId) ?? [];
    siblings.push(document);
    children.set(parentId, siblings);
  }
  for (const siblings of children.values()) {
    siblings.sort(
      (a, b) =>
        (order.get(a.id) ?? nodes.size) - (order.get(b.id) ?? nodes.size)
    );
  }

  const ordered: Document[] = [];
  const hierarchy = new Map<
    string,
    NonNullable<SharingOverviewRow["hierarchy"]>
  >();
  const seen = new Set<string>();
  const stack = [...(children.get(null) ?? [])].reverse();
  while (stack.length) {
    const document = stack.pop();
    if (!document || seen.has(document.id)) {
      continue;
    }
    seen.add(document.id);
    ordered.push(document);
    const ancestors = hierarchy.get(document.id);
    const ancestorLines = ancestors
      ? [...ancestors.ancestorLines, ancestors.continues]
      : [];
    const descendants = children.get(document.id) ?? [];
    for (let index = descendants.length - 1; index >= 0; index--) {
      const child = descendants[index];
      hierarchy.set(child.id, {
        parentId: document.id,
        parentTitle: document.title,
        ancestorLines,
        continues: index < descendants.length - 1,
      });
      stack.push(child);
    }
  }
  // Keep documents absent from or inconsistent with an older navigation tree.
  ordered.push(...documents.filter(({ id }) => !seen.has(id)));
  return { ordered, hierarchy };
}

async function createdDocumentScope(actor: User) {
  const [collectionIds, membershipIds] = await Promise.all([
    actor.collectionIds({ skipCache: true }),
    Document.membershipDocumentIds(actor.id, { skipCache: true }),
  ]);
  return {
    createdById: actor.id,
    [Op.or]: [
      { collectionId: collectionIds },
      { id: membershipIds },
      { publishedAt: null },
    ],
  };
}

function workspaceAccess(permission?: CollectionPermission | null) {
  switch (permission) {
    case CollectionPermission.ReadWrite:
      return "edit";
    case CollectionPermission.Read:
      return "view";
    case CollectionPermission.Admin:
      return "manage";
    default:
      return "none";
  }
}

function canInspect(actor: User, document: Document) {
  return (
    can(actor, "listUsers", actor.team) &&
    can(actor, "update", document) &&
    (!document.collectionId || can(actor, "read", document.collection))
  );
}

async function getPublications(
  actor: User,
  documents: Document[],
  maySee: boolean,
  collection?: Collection | null
) {
  const results = new Map<string, WebPublication>();
  if (!maySee) {
    documents.forEach(({ id }) => results.set(id, "restricted"));
    return results;
  }
  if (!documents.length) {
    return results;
  }

  const collectionIds = uniqueCollectionIds(documents);
  const collections = collection
    ? [collection]
    : await Collection.scope("withDocumentStructure").findAll({
        where: { id: collectionIds, teamId: actor.teamId },
        attributes: ["id", "archivedAt", "sharing", "documentStructure"],
      });
  const byId = new Map(
    collections.map((collection) => [collection.id, collection])
  );
  const parentsByCollection = new Map(
    collections.map((collection) => [
      collection.id,
      indexParents(collection.documentStructure ?? []),
    ])
  );
  const parentIds = new Set<string>();
  for (const document of documents) {
    const parents = document.collectionId
      ? parentsByCollection.get(document.collectionId)
      : undefined;
    for (
      let parent = parents?.get(document.id);
      parent;
      parent = parents?.get(parent)
    ) {
      parentIds.add(parent);
    }
  }

  const [documentShares, collectionShares] = await Promise.all([
    Share.getPublicSharesForDocumentIds(actor.teamId, [
      ...new Set([...documents.map((doc) => doc.id), ...parentIds]),
    ]),
    Share.getPublicSharesForCollectionIds(actor.teamId, collectionIds),
  ]);
  const directlyShared = new Set(
    documentShares.map((share) => share.documentId)
  );
  const inheritedParents = new Set(
    documentShares
      .filter((share) => share.includeChildDocuments)
      .map((share) => share.documentId)
  );
  const inheritedCollections = new Set(
    collectionShares
      .filter((share) => share.includeChildDocuments)
      .map((share) => share.collectionId)
  );
  const publishedParents = await Document.unscoped().findAll({
    attributes: ["id", "collectionId"],
    where: {
      id: [...parentIds].filter((id) => inheritedParents.has(id)),
      teamId: actor.teamId,
      archivedAt: null,
      publishedAt: { [Op.ne]: null },
    },
  });
  const parentCollections = new Map(
    publishedParents.map((doc) => [doc.id, doc.collectionId])
  );

  for (const document of documents) {
    const collection = document.collectionId
      ? byId.get(document.collectionId)
      : undefined;
    const parents = collection && parentsByCollection.get(collection.id);
    let state: WebPublication = "unpublished";
    if (directlyShared.has(document.id)) {
      state = "document";
    } else if (
      collection &&
      !collection.archivedAt &&
      !document.isDraft &&
      parents?.has(document.id)
    ) {
      if (inheritedCollections.has(collection.id)) {
        state = "collection";
      } else {
        for (
          let parent = parents.get(document.id);
          parent;
          parent = parents.get(parent)
        ) {
          if (parentCollections.get(parent) === collection.id) {
            state = "parent";
            break;
          }
        }
      }
    }
    if (
      state !== "unpublished" &&
      (!actor.team.sharing ||
        actor.team.suspendedAt ||
        (!(document.isDraft && !document.collectionId) && !collection?.sharing))
    ) {
      state = "blocked";
    }
    results.set(document.id, state);
  }
  return results;
}

function indexParents(nodes: NavigationNode[]) {
  const parents = new Map<string, string | null>();
  const stack = nodes
    .map((node) => ({ node, parent: null as string | null }))
    .reverse();
  while (stack.length) {
    const entry = stack.pop();
    if (!entry || parents.has(entry.node.id)) {
      continue;
    }
    parents.set(entry.node.id, entry.parent);
    const children = entry.node.children ?? [];
    for (let index = children.length - 1; index >= 0; index--) {
      stack.push({ node: children[index], parent: entry.node.id });
    }
  }
  return parents;
}

function uniqueCollectionIds(documents: Document[]) {
  return [
    ...new Set(
      documents.flatMap(({ collectionId }) =>
        collectionId ? [collectionId] : []
      )
    ),
  ];
}

async function loadCreatorNames(actor: User, ids: string[]) {
  if (!ids.length) {
    return new Map<string, string>();
  }

  const users = await User.findAll({
    where: { teamId: actor.teamId, id: [...new Set(ids)] },
    attributes: ["id", "name"],
  });
  return new Map(users.map(({ id, name }) => [id, name]));
}

function loadUsers(actor: User, withNames: boolean) {
  return User.findAll({
    where: { teamId: actor.teamId, suspendedAt: null },
    attributes: ["id", "teamId", "role", ...(withNames ? ["name"] : [])],
    ...(withNames
      ? {
          order: [
            ["name", "ASC"],
            ["id", "ASC"],
          ],
        }
      : {}),
  });
}

interface Grants {
  document: Document;
  collection: Collection | null;
  documentMembers: Map<string, Memberships>;
  collectionMembers: Map<string, Memberships> | undefined;
}

async function loadGrants(actor: User, documents: Document[]) {
  const [documentGrants, collectionGrants] = await Promise.all([
    Document.scope("withAllMemberships").findAll({
      where: { id: documents.map(({ id }) => id), teamId: actor.teamId },
      attributes: [
        "id",
        "teamId",
        "createdById",
        "publishedAt",
        "archivedAt",
        "deletedAt",
        "collectionId",
      ],
    }),
    Collection.scope("withAllMemberships").findAll({
      where: { id: uniqueCollectionIds(documents), teamId: actor.teamId },
      attributes: ["id", "teamId", "permission", "archivedAt"],
    }),
  ]);
  const collections = new Map(
    collectionGrants.map((collection) => [
      collection.id,
      {
        collection,
        members: indexMemberships(collection),
      },
    ])
  );
  return new Map<string, Grants>(
    documentGrants.map((document) => {
      const parent = document.collectionId
        ? collections.get(document.collectionId)
        : undefined;
      return [
        document.id,
        {
          document,
          collection: parent?.collection ?? null,
          documentMembers: indexMemberships(document),
          collectionMembers: parent?.members,
        },
      ];
    })
  );
}

function indexMemberships(target: Memberships) {
  const byUser = new Map<string, Memberships>();
  const record = (id: string) => {
    let value = byUser.get(id);
    if (!value) {
      value = { memberships: [], groupMemberships: [] };
      byUser.set(id, value);
    }
    return value;
  };
  for (const membership of target.memberships) {
    record(membership.userId).memberships.push(membership);
  }
  for (const membership of target.groupMemberships) {
    for (const groupUser of membership.group.groupUsers) {
      record(groupUser.userId).groupMemberships.push(membership);
    }
  }
  return byUser;
}

function evaluateDocumentMembers(
  grants: Grants,
  users: User[],
  options?: RosterPage | "presence"
) {
  const { document, collection, documentMembers, collectionMembers } = grants;

  // Policies take models whose memberships are scoped to the actor. Use
  // separate in-memory instances so these checks cannot alter loaded grants.
  const policyDocument = Document.build(document.get());
  const policyCollection = collection && Collection.build(collection.get());
  policyDocument.collection = policyCollection;
  return evaluateMembers(
    users,
    (user) => {
      Object.assign(
        policyDocument,
        documentMembers.get(user.id) ?? emptyMemberships
      );
      if (policyCollection) {
        Object.assign(
          policyCollection,
          collectionMembers?.get(user.id) ?? emptyMemberships
        );
      }
      if (!can(user, "read", policyDocument)) {
        return null;
      }
      return can(user, "manageUsers", policyDocument)
        ? "manage"
        : can(user, "update", policyDocument)
          ? "edit"
          : "view";
    },
    (user, role) => getSource(user, policyDocument, role),
    options
  );
}

async function loadCollectionMembers(
  actor: User,
  id: string,
  page?: RosterPage
) {
  const [collection, users] = await Promise.all([
    Collection.scope("withAllMemberships").findOne({
      where: { id, teamId: actor.teamId, archivedAt: null },
      attributes: ["id", "teamId", "permission", "archivedAt"],
    }),
    loadUsers(actor, !!page),
  ]);
  if (!collection) {
    throw NotFoundError();
  }
  const memberships = indexMemberships(collection);
  const policyCollection = Collection.build(collection.get());
  return evaluateMembers(
    users,
    (user) => {
      Object.assign(
        policyCollection,
        memberships.get(user.id) ?? emptyMemberships
      );
      if (!can(user, "readDocument", policyCollection)) {
        return null;
      }
      return can(user, "manageUsers", policyCollection)
        ? "manage"
        : can(user, "updateDocument", policyCollection)
          ? "edit"
          : "view";
    },
    (user, role) => getCollectionSource(user, policyCollection, role, false),
    page
  );
}

function evaluateMembers(
  users: User[],
  getRole: (user: User) => SharingRole | null,
  describe: (user: User, role: SharingRole) => MemberSource,
  options?: RosterPage | "presence"
) {
  const page = options === "presence" ? undefined : options;
  const counts = { manage: 0, edit: 0, view: 0 };
  const members: SharingOverviewMember[] = [];
  for (const user of users) {
    const role = getRole(user);
    if (!role) {
      continue;
    }
    const position = counts[role]++;
    if (options === "presence" && counts.manage && counts.edit && counts.view) {
      break;
    }
    if (
      role === page?.role &&
      position >= page.offset &&
      position < page.offset + page.limit
    ) {
      members.push({
        id: user.id,
        name: user.name,
        ...describe(user, role),
      });
    }
  }
  return { counts, members };
}

function getSource(
  user: User,
  document: Document,
  role: SharingRole
): MemberSource {
  if (
    role === "manage" &&
    document.isDraft &&
    document.createdById === user.id
  ) {
    return { source: "creator" };
  }
  const permission = rolePermissions[role];
  const documentGrant = [
    ...document.memberships,
    ...document.groupMemberships,
  ].find((grant) => grant.permission === permission);
  if (documentGrant) {
    return {
      source: documentGrant.sourceId ? "parent" : "document",
      groupName:
        "group" in documentGrant ? documentGrant.group?.name : undefined,
    };
  }
  return getCollectionSource(user, document.collection, role, true);
}

function getCollectionSource(
  user: User,
  collection: Collection | null,
  role: SharingRole,
  inherited: boolean
): MemberSource {
  if (
    collection?.permission &&
    !user.isGuest &&
    (role === "view" ||
      (role === "edit" &&
        !user.isViewer &&
        collection.permission === CollectionPermission.ReadWrite))
  ) {
    return { source: "workspace" };
  }
  const permission = rolePermissions[role];
  const collectionGrant =
    collection &&
    [...collection.memberships, ...collection.groupMemberships].find(
      (grant) => role === "view" || String(grant.permission) === permission
    );
  return {
    source: inherited ? "collection" : "collectionGrant",
    groupName:
      collectionGrant && "group" in collectionGrant
        ? collectionGrant.group?.name
        : undefined,
  };
}
