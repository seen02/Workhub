import { expect, it } from "vitest";
import { CollectionPermission, DocumentPermission } from "@shared/types";
import { individualSharingScope } from "@shared/types/sharingOverview";
import { GroupMembership, UserMembership } from "@server/models";
import {
  buildAdmin,
  buildCollection,
  buildDocument,
  buildDraftDocument,
  buildGroup,
  buildGroupUser,
  buildShare,
  buildTeam,
  buildUser,
  buildViewer,
} from "@server/test/factories";
import { getTestServer } from "@server/test/support";

const server = getTestServer();

it("counts the highest effective role once and only returns rosters to authorized creators", async () => {
  const team = await buildTeam();
  const actor = await buildUser({ teamId: team.id });
  const editor = await buildUser({ teamId: team.id });
  const viewer = await buildViewer({ teamId: team.id });
  await buildUser({ teamId: team.id, suspendedAt: new Date() });
  const collection = await buildCollection({
    teamId: team.id,
    userId: actor.id,
    permission: CollectionPermission.Read,
  });
  const document = await buildDocument({
    teamId: team.id,
    userId: actor.id,
    collectionId: collection.id,
  });
  const group = await buildGroup({ teamId: team.id, userId: actor.id });
  await buildGroupUser({
    teamId: team.id,
    groupId: group.id,
    userId: editor.id,
  });
  await GroupMembership.create({
    collectionId: collection.id,
    groupId: group.id,
    createdById: actor.id,
    permission: CollectionPermission.ReadWrite,
  });
  await UserMembership.create({
    documentId: document.id,
    userId: editor.id,
    createdById: actor.id,
    permission: DocumentPermission.Read,
  });
  const response = await server.post("/api/documents.sharingOverview", actor, {
    body: {},
  });
  expect(response.status).toBe(200);
  expect((await response.json()).data).toEqual([
    expect.objectContaining({
      id: document.id,
      workspaceAccess: "view",
      counts: { manage: 1, edit: 1, view: 1 },
    }),
  ]);
  const body = { id: document.id, role: "edit" };
  const members = await server.post("/api/documents.sharingMembers", actor, {
    body,
  });
  expect(members.status).toBe(200);
  expect(await members.json()).toMatchObject({
    data: [
      {
        id: editor.id,
        name: editor.name,
        source: "collection",
        groupName: group.name,
      },
    ],
    total: 1,
  });
  const denied = await server.post("/api/documents.sharingMembers", viewer, {
    body,
  });
  expect(denied.status).toBe(404);
});

it("restricts collection endpoints to creators and managers and excludes drafts", async () => {
  const team = await buildTeam();
  const owner = await buildUser({ teamId: team.id });
  const editor = await buildUser({ teamId: team.id });
  const reader = await buildViewer({ teamId: team.id });
  const collection = await buildCollection({
    teamId: team.id,
    userId: owner.id,
    permission: CollectionPermission.Read,
  });
  await UserMembership.create({
    collectionId: collection.id,
    userId: editor.id,
    createdById: owner.id,
    permission: CollectionPermission.ReadWrite,
  });
  const document = await buildDocument({
    teamId: team.id,
    userId: owner.id,
    collectionId: collection.id,
  });
  await buildDraftDocument({
    teamId: team.id,
    userId: owner.id,
    collectionId: collection.id,
  });
  const privateCollection = await buildCollection({
    teamId: team.id,
    userId: owner.id,
    permission: null,
  });
  const privateDocument = await buildDocument({
    teamId: team.id,
    userId: owner.id,
    collectionId: privateCollection.id,
  });

  const summary = await server.post("/api/collections.sharingOverview", owner, {
    body: { id: collection.id },
  });
  expect(summary.status).toBe(200);
  expect((await summary.json()).data).toMatchObject({
    id: collection.id,
    creatorName: owner.name,
    workspaceAccess: "view",
    counts: { manage: 1, edit: 1, view: 1 },
  });
  const editors = await server.post("/api/collections.sharingMembers", owner, {
    body: { id: collection.id, role: "edit" },
  });
  expect(editors.status).toBe(200);
  expect(await editors.json()).toMatchObject({
    data: [{ id: editor.id, source: "collectionGrant" }],
    total: 1,
  });

  const documents = await server.post("/api/documents.sharingOverview", owner, {
    body: { collectionId: collection.id },
  });
  expect(documents.status).toBe(200);
  expect((await documents.json()).data).toEqual([
    expect.objectContaining({
      id: document.id,
      creatorName: owner.name,
      counts: { manage: 1, edit: 1, view: 1 },
    }),
  ]);
  const body = { id: document.id, collectionId: collection.id, role: "edit" };
  for (const user of [reader, editor]) {
    expect(
      (
        await server.post("/api/collections.sharingOverview", user, {
          body: { id: collection.id },
        })
      ).status
    ).toBe(403);
    expect(
      (
        await server.post("/api/collections.sharingMembers", user, {
          body: { id: collection.id, role: "edit" },
        })
      ).status
    ).toBe(403);
    expect(
      (
        await server.post("/api/documents.sharingOverview", user, {
          body: { collectionId: collection.id },
        })
      ).status
    ).toBe(403);
    expect(
      (await server.post("/api/documents.sharingMembers", user, { body }))
        .status
    ).toBe(403);
    expect(
      (
        await server.post("/api/documents.sharingTotals", user, {
          body: { collectionId: collection.id },
        })
      ).status
    ).toBe(403);
  }
  const ownerRoster = await server.post(
    "/api/documents.sharingMembers",
    owner,
    {
      body,
    }
  );
  expect(ownerRoster.status).toBe(200);
  expect(await ownerRoster.json()).toMatchObject({
    data: [{ id: editor.id, source: "collection" }],
    total: 1,
  });
  const inaccessible = await server.post(
    "/api/documents.sharingOverview",
    editor,
    {
      body: { collectionId: privateCollection.id },
    }
  );
  expect(inaccessible.status).toBe(403);
  const mismatched = await server.post("/api/documents.sharingMembers", owner, {
    body: { ...body, id: privateDocument.id },
  });
  expect(mismatched.status).toBe(404);
});

it("counts eligible documents across every page, including documents in collections the user does not manage", async () => {
  const team = await buildTeam({ sharing: true });
  const actor = await buildUser({ teamId: team.id });
  const other = await buildUser({ teamId: team.id });
  const viewer = await buildViewer({ teamId: team.id });
  const managed = await buildCollection({
    teamId: team.id,
    userId: other.id,
    permission: CollectionPermission.Read,
    sharing: true,
  });
  const otherCollection = await buildCollection({
    teamId: team.id,
    userId: other.id,
    permission: CollectionPermission.Read,
  });
  await UserMembership.create({
    collectionId: managed.id,
    userId: actor.id,
    createdById: other.id,
    permission: CollectionPermission.Admin,
  });
  await UserMembership.create({
    collectionId: otherCollection.id,
    userId: actor.id,
    createdById: other.id,
    permission: CollectionPermission.ReadWrite,
  });
  const parent = await buildDocument({
    teamId: team.id,
    userId: other.id,
    collectionId: managed.id,
  });
  const child = await buildDocument({
    teamId: team.id,
    userId: actor.id,
    collectionId: managed.id,
    parentDocumentId: parent.id,
  });
  await buildShare({
    teamId: team.id,
    userId: other.id,
    documentId: parent.id,
    published: true,
    includeChildDocuments: true,
  });
  await UserMembership.create({
    documentId: child.id,
    userId: viewer.id,
    createdById: actor.id,
    permission: DocumentPermission.ReadWrite,
  });
  const otherDocument = () =>
    buildDocument({
      teamId: team.id,
      userId: other.id,
      collectionId: otherCollection.id,
    });
  const delegated = await otherDocument();
  const editOnly = await otherDocument();
  const created = await buildDocument({
    teamId: team.id,
    userId: actor.id,
    collectionId: otherCollection.id,
    parentDocumentId: editOnly.id,
  });
  for (const [document, permission] of [
    [delegated, DocumentPermission.Admin],
    [editOnly, DocumentPermission.ReadWrite],
  ] as const) {
    await UserMembership.create({
      documentId: document.id,
      userId: actor.id,
      createdById: other.id,
      permission,
    });
  }

  const scope = await server.post("/api/collections.sharingScope", actor, {
    body: {},
  });
  expect(await scope.json()).toMatchObject({
    data: expect.arrayContaining([managed.id, otherCollection.id]),
    collections: expect.arrayContaining([
      expect.objectContaining({ id: managed.id, canInspectPermissions: true }),
      expect.objectContaining({
        id: otherCollection.id,
        canInspectPermissions: false,
        canOpen: true,
      }),
    ]),
  });
  const deniedSummary = await server.post(
    "/api/collections.sharingOverview",
    actor,
    { body: { id: otherCollection.id } }
  );
  expect(deniedSummary.status).toBe(403);
  const summary = await server.post("/api/collections.sharingOverview", actor, {
    body: { id: managed.id },
  });
  expect((await summary.json()).data).toMatchObject({
    id: managed.id,
    creatorName: other.name,
  });
  const firstPage = await server.post("/api/documents.sharingOverview", actor, {
    body: { collectionId: managed.id, limit: 1 },
  });
  expect(await firstPage.json()).toMatchObject({
    hasMore: true,
    data: [{ id: parent.id, creatorName: other.name }],
  });
  const secondPage = await server.post(
    "/api/documents.sharingOverview",
    actor,
    {
      body: { collectionId: managed.id, limit: 1, offset: 1 },
    }
  );
  expect(await secondPage.json()).toMatchObject({
    hasMore: false,
    data: [{ id: child.id, creatorName: actor.name }],
  });
  const selected = await server.post("/api/documents.sharingTotals", actor, {
    body: { collectionId: managed.id },
  });
  expect((await selected.json()).data).toEqual({
    published: 2,
    manage: 2,
    edit: 1,
    view: 1,
    hasIndividualDocuments: false,
  });
  const all = await server.post("/api/documents.sharingTotals", actor, {
    body: {},
  });
  expect((await all.json()).data).toEqual({
    published: 2,
    manage: 4,
    edit: 2,
    view: 3,
    hasIndividualDocuments: false,
  });
  const grouped = await server.post("/api/documents.sharingOverview", actor, {
    body: { collectionId: otherCollection.id },
  });
  expect(grouped.status).toBe(200);
  const { data: groupedRows } = await grouped.json();
  expect(groupedRows).toHaveLength(2);
  expect(groupedRows).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: created.id,
        creatorName: actor.name,
        collectionName: otherCollection.name,
        counts: { manage: 1, edit: 1, view: 1 },
      }),
      expect.objectContaining({ id: delegated.id, creatorName: other.name }),
    ])
  );
  const individual = await server.post(
    "/api/documents.sharingOverview",
    actor,
    {
      body: { collectionId: individualSharingScope },
    }
  );
  expect(await individual.json()).toMatchObject({ data: [] });
  const scopedTotals = await server.post(
    "/api/documents.sharingTotals",
    actor,
    {
      body: { collectionId: otherCollection.id },
    }
  );
  expect((await scopedTotals.json()).data).toMatchObject({
    manage: 2,
    edit: 1,
  });

  const deniedRoster = await server.post(
    "/api/documents.sharingMembers",
    actor,
    {
      body: {
        id: editOnly.id,
        collectionId: otherCollection.id,
        role: "manage",
      },
    }
  );
  expect(deniedRoster.status).toBe(403);
  const permittedRoster = await server.post(
    "/api/documents.sharingMembers",
    actor,
    {
      body: {
        id: delegated.id,
        collectionId: otherCollection.id,
        role: "manage",
      },
    }
  );
  expect(await permittedRoster.json()).toMatchObject({
    total: 2,
    data: expect.arrayContaining([
      expect.objectContaining({ id: actor.id, source: "document" }),
      expect.objectContaining({ id: other.id, source: "collection" }),
    ]),
  });
});

it("counts shared collection permissions while keeping document grants, drafts, and web publication distinct", async () => {
  const team = await buildTeam({ sharing: true });
  const admin = await buildAdmin({ teamId: team.id });
  const owner = await buildUser({ teamId: team.id, suspendedAt: new Date() });
  const editor = await buildUser({ teamId: team.id });
  const viewer = await buildViewer({ teamId: team.id });
  const collection = await buildCollection({
    teamId: team.id,
    userId: owner.id,
    permission: null,
    sharing: true,
  });
  await UserMembership.create({
    collectionId: collection.id,
    userId: editor.id,
    createdById: owner.id,
    permission: CollectionPermission.ReadWrite,
  });
  const documentOptions = {
    teamId: team.id,
    userId: editor.id,
    collectionId: collection.id,
  };
  const published = await buildDocument(documentOptions);
  const ordinary = await buildDocument(documentOptions);
  const parent = await buildDocument(documentOptions);
  const child = await buildDocument({
    ...documentOptions,
    parentDocumentId: parent.id,
  });
  await buildDraftDocument(documentOptions);

  await buildShare({
    teamId: team.id,
    userId: editor.id,
    documentId: published.id,
    published: true,
  });
  await UserMembership.create({
    documentId: parent.id,
    userId: editor.id,
    permission: DocumentPermission.Admin,
    createdById: editor.id,
  });
  const group = await buildGroup({ teamId: team.id, userId: editor.id });
  await buildGroupUser({
    groupId: group.id,
    userId: viewer.id,
    teamId: team.id,
  });
  await GroupMembership.create({
    documentId: parent.id,
    groupId: group.id,
    permission: DocumentPermission.Read,
    createdById: editor.id,
  });

  const other = await buildCollection({
    teamId: team.id,
    userId: editor.id,
    permission: CollectionPermission.Read,
  });
  await buildDocument({ ...documentOptions, collectionId: other.id });
  const selected = await server.post("/api/documents.sharingTotals", admin, {
    body: { collectionId: collection.id },
  });
  expect(selected.status).toBe(200);
  expect((await selected.json()).data).toMatchObject({
    published: 1,
    manage: 3,
    edit: 2,
    view: 2,
  });
  const all = await server.post("/api/documents.sharingTotals", admin, {
    body: {},
  });
  expect(all.status).toBe(200);
  expect((await all.json()).data).toMatchObject({
    published: 1,
    manage: 4,
    edit: 2,
    view: 3,
  });

  const inherited = await server.post("/api/documents.sharingMembers", admin, {
    body: { id: child.id, collectionId: collection.id, role: "view" },
  });
  expect(inherited.status).toBe(200);
  expect(await inherited.json()).toMatchObject({
    data: [{ id: viewer.id, source: "parent", groupName: group.name }],
    total: 1,
  });

  await UserMembership.create({
    documentId: ordinary.id,
    userId: viewer.id,
    permission: DocumentPermission.Read,
    createdById: editor.id,
  });
  const updated = await server.post("/api/documents.sharingTotals", admin, {
    body: { collectionId: collection.id },
  });
  expect(updated.status).toBe(200);
  expect((await updated.json()).data).toMatchObject({
    published: 1,
    manage: 3,
    edit: 2,
    view: 3,
  });
});

it("keeps parent and child context when the collection list is paged or filtered", async () => {
  const team = await buildTeam({ sharing: true });
  const actor = await buildUser({ teamId: team.id });
  const collection = await buildCollection({
    teamId: team.id,
    userId: actor.id,
    sharing: true,
  });
  const parent = await buildDocument({
    teamId: team.id,
    userId: actor.id,
    collectionId: collection.id,
  });
  const child = await buildDocument({
    teamId: team.id,
    userId: actor.id,
    collectionId: collection.id,
    parentDocumentId: parent.id,
  });
  const grandchild = await buildDocument({
    teamId: team.id,
    userId: actor.id,
    collectionId: collection.id,
    parentDocumentId: child.id,
  });
  await buildShare({
    teamId: team.id,
    userId: actor.id,
    documentId: grandchild.id,
    published: true,
  });
  const list = (body: {
    limit?: number;
    offset?: number;
    publication?: string;
  }) =>
    server.post("/api/documents.sharingOverview", actor, {
      body: { collectionId: collection.id, ...body },
    });
  const first = await list({ limit: 1 });
  expect(await first.json()).toMatchObject({
    data: [{ id: parent.id }],
    hasMore: true,
  });
  const second = await list({ offset: 1, limit: 1 });
  expect(await second.json()).toMatchObject({
    data: [
      {
        id: child.id,
        hierarchy: {
          parentId: parent.id,
          parentTitle: parent.title,
          ancestorLines: [],
          continues: false,
        },
      },
    ],
    hasMore: true,
  });
  const published = await list({ publication: "published" });
  expect((await published.json()).data).toEqual([
    expect.objectContaining({
      id: grandchild.id,
      hierarchy: {
        parentId: child.id,
        parentTitle: child.title,
        ancestorLines: [false],
        continues: false,
      },
    }),
  ]);
});

it("includes inherited publication without a child share and applies publication filters before paging", async () => {
  const team = await buildTeam({ sharing: true });
  const actor = await buildUser({ teamId: team.id });
  const collection = await buildCollection({
    teamId: team.id,
    userId: actor.id,
    sharing: true,
  });
  const parent = await buildDocument({
    teamId: team.id,
    userId: actor.id,
    collectionId: collection.id,
  });
  const child = await buildDocument({
    teamId: team.id,
    userId: actor.id,
    collectionId: collection.id,
    parentDocumentId: parent.id,
  });
  await collection.reload();
  if (!collection.getDocumentParents(child.id)?.includes(parent.id)) {
    await collection.addDocumentToStructure(parent);
    await collection.addDocumentToStructure(child);
  }
  const share = await buildShare({
    teamId: team.id,
    userId: actor.id,
    documentId: parent.id,
    includeChildDocuments: true,
    published: true,
  });
  const unpublished = await buildDocument({
    teamId: team.id,
    userId: actor.id,
  });
  const first = await server.post("/api/documents.sharingOverview", actor, {
    body: { publication: "published", limit: 1 },
  });
  expect(first.status).toBe(200);
  const result = await first.json();
  expect(result.hasMore).toBe(true);
  const second = await server.post("/api/documents.sharingOverview", actor, {
    body: { publication: "published", limit: 1, offset: 1 },
  });
  expect(second.status).toBe(200);
  const nextPage = await second.json();
  expect(nextPage.hasMore).toBe(false);
  expect([...result.data, ...nextPage.data]).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: parent.id, publication: "document" }),
      expect.objectContaining({ id: child.id, publication: "parent" }),
    ])
  );
  const privatePage = await server.post(
    "/api/documents.sharingOverview",
    actor,
    { body: { publication: "unpublished" } }
  );
  expect((await privatePage.json()).data).toEqual([
    expect.objectContaining({ id: unpublished.id }),
  ]);

  await share.update({ revokedAt: new Date() });
  const revoked = await server.post("/api/documents.sharingOverview", actor, {
    body: { publication: "published" },
  });
  expect((await revoked.json()).data).toEqual([]);

  await buildShare({
    teamId: team.id,
    userId: actor.id,
    collectionId: collection.id,
    includeChildDocuments: true,
    published: true,
  });
  const inherited = await server.post("/api/documents.sharingOverview", actor, {
    body: { publication: "published" },
  });
  expect((await inherited.json()).data).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: parent.id, publication: "collection" }),
      expect.objectContaining({ id: child.id, publication: "collection" }),
    ])
  );

  await collection.update({ sharing: false });
  const blocked = await server.post("/api/documents.sharingOverview", actor, {
    body: { publication: "unpublished" },
  });
  expect((await blocked.json()).data).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: parent.id, publication: "blocked" }),
      expect.objectContaining({ id: child.id, publication: "blocked" }),
    ])
  );
});

it("audits private collections and documents for workspace admins without granting access to their contents", async () => {
  const team = await buildTeam({ sharing: true });
  const owner = await buildUser({ teamId: team.id });
  const admin = await buildAdmin({ teamId: team.id });
  const collection = await buildCollection({
    teamId: team.id,
    userId: owner.id,
    permission: null,
  });
  const document = await buildDocument({
    teamId: team.id,
    userId: owner.id,
    collectionId: collection.id,
  });
  const draft = await buildDraftDocument({
    teamId: team.id,
    userId: owner.id,
    collectionId: collection.id,
  });
  const foreign = await buildCollection({ permission: null });
  const share = await buildShare({
    teamId: team.id,
    userId: owner.id,
    documentId: document.id,
    published: true,
  });

  const scope = await server.post("/api/collections.sharingScope", admin);
  expect(scope.status).toBe(200);
  expect(await scope.json()).toMatchObject({
    data: [collection.id],
    collections: [
      {
        id: collection.id,
        name: collection.name,
        isPrivate: true,
        canOpen: false,
        permissionReadOnly: true,
      },
    ],
  });
  const summary = await server.post("/api/collections.sharingOverview", admin, {
    body: { id: collection.id },
  });
  expect(summary.status).toBe(200);
  expect((await summary.json()).data.counts).toEqual({
    manage: 1,
    edit: 0,
    view: 0,
  });

  const body = { collectionId: collection.id };
  const documents = await server.post("/api/documents.sharingOverview", admin, {
    body,
  });
  expect(documents.status).toBe(200);
  const rows = (await documents.json()).data;
  expect(rows).toHaveLength(2);
  expect(rows).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: document.id,
        title: document.title,
        publication: "document",
        canOpen: false,
        permissionReadOnly: true,
        counts: { manage: 1, edit: 0, view: 0 },
      }),
      expect.objectContaining({
        id: draft.id,
        draft: true,
        canOpen: false,
        permissionReadOnly: true,
      }),
    ])
  );
  expect(rows[0]).not.toHaveProperty("content");

  const roster = await server.post("/api/documents.sharingMembers", admin, {
    body: { ...body, id: document.id, role: "manage" },
  });
  expect(roster.status).toBe(200);
  expect(await roster.json()).toMatchObject({
    data: [{ id: owner.id, source: "collection" }],
    total: 1,
  });
  const totals = await server.post("/api/documents.sharingTotals", admin, {
    body,
  });
  expect(totals.status).toBe(200);
  expect((await totals.json()).data).toMatchObject({ published: 1, manage: 2 });

  expect(
    (
      await server.post("/api/documents.info", admin, {
        body: { id: document.id },
      })
    ).status
  ).toBe(403);
  expect(
    (
      await server.post("/api/collections.sharingOverview", admin, {
        body: { id: foreign.id },
      })
    ).status
  ).toBe(404);
  expect(
    (
      await server.post("/api/shares.update", admin, {
        body: { id: share.id, published: false },
      })
    ).status
  ).toBe(403);
  expect(
    (
      await server.post("/api/shares.revoke", admin, {
        body: { id: share.id },
      })
    ).status
  ).toBe(403);
});

it("requires resource management for permission mutations by workspace admins", async () => {
  const team = await buildTeam({ sharing: true });
  const owner = await buildUser({ teamId: team.id });
  const admin = await buildAdmin({ teamId: team.id });
  const recipient = await buildUser({ teamId: team.id });
  const collection = await buildCollection({
    teamId: team.id,
    userId: owner.id,
    sharing: true,
  });
  const document = await buildDocument({
    teamId: team.id,
    userId: owner.id,
    collectionId: collection.id,
  });
  const group = await buildGroup({ teamId: team.id, userId: owner.id });
  const groupChange = { id: collection.id, groupId: group.id };
  const collectionChange = { id: collection.id, userId: recipient.id };
  const documentChange = { id: document.id, userId: recipient.id };
  const collectionShare = { collectionId: collection.id, published: true };
  const documentShare = { documentId: document.id, published: true };

  const editName = await server.post("/api/collections.update", admin, {
    body: { id: collection.id, name: "Renamed collection" },
  });
  expect(editName.status).toBe(200);
  for (const [path, body] of [
    ["collections.add_user", collectionChange],
    ["collections.remove_user", collectionChange],
    ["collections.add_group", groupChange],
    ["collections.remove_group", groupChange],
    ["collections.update", { id: collection.id, permission: null }],
    ["documents.add_user", documentChange],
    ["documents.remove_user", documentChange],
    ["documents.add_group", { ...groupChange, id: document.id }],
    ["documents.remove_group", { ...groupChange, id: document.id }],
    ["shares.create", documentShare],
    ["shares.create", collectionShare],
  ] as const) {
    const response = await server.post("/api/" + path, admin, { body });
    expect(response.status, path).toBe(403);
  }

  await UserMembership.create({
    documentId: document.id,
    userId: admin.id,
    permission: DocumentPermission.Admin,
    createdById: owner.id,
  });
  expect(
    (
      await server.post("/api/documents.add_user", admin, {
        body: documentChange,
      })
    ).status
  ).toBe(200);
  expect(
    (
      await server.post("/api/collections.add_user", admin, {
        body: collectionChange,
      })
    ).status
  ).toBe(403);
  const shared = await server.post("/api/shares.create", admin, {
    body: documentShare,
  });
  expect(shared.status).toBe(200);
  const sharedId = (await shared.json()).data.id;
  const shareList = await server.post("/api/shares.list", admin);
  expect(shareList.status).toBe(200);
  const policy = (await shareList.json()).policies.find(
    ({ id }: { id: string }) => id === sharedId
  );
  expect(policy?.abilities.update).toBeTruthy();
  expect(policy?.abilities.revoke).toBeTruthy();
  expect(
    (
      await server.post("/api/shares.revoke", admin, {
        body: { id: sharedId },
      })
    ).status
  ).toBe(200);

  await buildGroupUser({
    groupId: group.id,
    userId: admin.id,
    teamId: team.id,
  });
  await GroupMembership.create({
    collectionId: collection.id,
    groupId: group.id,
    permission: CollectionPermission.Admin,
    createdById: owner.id,
  });
  expect(
    (
      await server.post("/api/collections.add_user", admin, {
        body: collectionChange,
      })
    ).status
  ).toBe(200);
  expect(
    (
      await server.post("/api/shares.create", admin, {
        body: collectionShare,
      })
    ).status
  ).toBe(200);
});
