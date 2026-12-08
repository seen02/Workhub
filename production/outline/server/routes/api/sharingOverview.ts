import type Router from "koa-router";
import { z } from "zod";
import { individualSharingScope } from "@shared/types/sharingOverview";
import {
  getCollectionSharingOverview,
  getDocumentSharingTotals,
  listCollectionSharingMembers,
  getCollectionSharingScope,
  listSharingMembers,
  listSharingOverview,
} from "@server/commands/sharingOverview";
import auth from "@server/middlewares/authentication";
import validate from "@server/middlewares/validate";
import type { APIContext } from "@server/types";
import { BaseSchema } from "./schema";

const page = {
  offset: z.number().int().nonnegative().default(0),
  limit: z.number().int().min(1).max(50).default(20),
};

const documentScope = z.union([
  z.string().uuid(),
  z.literal(individualSharingScope),
]);

const listSchema = BaseSchema.extend({
  body: z
    .object({
      ...page,
      collectionId: documentScope.optional(),
      publication: z.enum(["all", "published", "unpublished"]).default("all"),
    })
    .strict(),
});

const membersSchema = BaseSchema.extend({
  body: z
    .object({
      ...page,
      id: z.string().uuid(),
      role: z.enum(["manage", "edit", "view"]),
      collectionId: documentScope.optional(),
    })
    .strict(),
});

const collectionSchema = BaseSchema.extend({
  body: z.object({ id: z.string().uuid() }).strict(),
});

const totalsSchema = BaseSchema.extend({
  body: z.object({ collectionId: z.string().uuid().optional() }).strict(),
});

const collectionMembersSchema = membersSchema.extend({
  body: membersSchema.shape.body.omit({ collectionId: true }),
});

/**
 * Register the sharing endpoints alongside the other document routes.
 *
 * @param router the document API router.
 */
export function registerSharingOverviewRoutes(router: Router) {
  router.post("collections.sharingScope", auth(), async (ctx: APIContext) => {
    ctx.set("Cache-Control", "private, no-store");
    ctx.body = await getCollectionSharingScope(ctx.state.auth.user);
  });

  router.post(
    "documents.sharingTotals",
    auth(),
    validate(totalsSchema),
    async (ctx: APIContext<z.infer<typeof totalsSchema>>) => {
      ctx.set("Cache-Control", "private, no-store");
      ctx.body = {
        data: await getDocumentSharingTotals(
          ctx.state.auth.user,
          ctx.input.body.collectionId
        ),
      };
    }
  );

  router.post(
    "documents.sharingOverview",
    auth(),
    validate(listSchema),
    async (ctx: APIContext<z.infer<typeof listSchema>>) => {
      ctx.set("Cache-Control", "private, no-store");
      ctx.body = await listSharingOverview(ctx.state.auth.user, ctx.input.body);
    }
  );

  router.post(
    "documents.sharingMembers",
    auth(),
    validate(membersSchema),
    async (ctx: APIContext<z.infer<typeof membersSchema>>) => {
      const { id, role, offset, limit, collectionId } = ctx.input.body;
      ctx.set("Cache-Control", "private, no-store");
      ctx.body = await listSharingMembers(
        ctx.state.auth.user,
        id,
        role,
        offset,
        limit,
        collectionId
      );
    }
  );

  router.post(
    "collections.sharingOverview",
    auth(),
    validate(collectionSchema),
    async (ctx: APIContext<z.infer<typeof collectionSchema>>) => {
      ctx.set("Cache-Control", "private, no-store");
      ctx.body = {
        data: await getCollectionSharingOverview(
          ctx.state.auth.user,
          ctx.input.body.id
        ),
      };
    }
  );

  router.post(
    "collections.sharingMembers",
    auth(),
    validate(collectionMembersSchema),
    async (ctx: APIContext<z.infer<typeof collectionMembersSchema>>) => {
      const { id, ...page } = ctx.input.body;
      ctx.set("Cache-Control", "private, no-store");
      ctx.body = await listCollectionSharingMembers(
        ctx.state.auth.user,
        id,
        page
      );
    }
  );
}
