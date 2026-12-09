import { isHexColor } from "class-validator";
import {
  DisclosureIcon,
  DocumentIcon,
  EditIcon,
  EyeIcon,
  GlobeIcon,
  ShieldIcon,
} from "outline-icons";
import { rgba } from "polished";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type ReactNode,
} from "react";
import { Link } from "react-router-dom";
import styled from "styled-components";
import { colorPalette } from "@shared/constants";
import korean from "@shared/i18n/locales/ko_KR/translation.json";
import { s } from "@shared/styles";
import type {
  SharingCollection,
  SharingDocumentTotals,
  SharingOverviewMember,
  SharingOverviewRow,
  SharingOverviewTarget,
  SharingRole,
  WebPublication,
} from "@shared/types/sharingOverview";
import { individualSharingScope } from "@shared/types/sharingOverview";
import Empty from "~/components/Empty";
import CollectionIcon from "~/components/Icons/CollectionIcon";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "~/components/primitives/Popover";
import useCurrentUser from "~/hooks/useCurrentUser";
import useIsMounted from "~/hooks/useIsMounted";
import useOnScreen from "~/hooks/useOnScreen";
import usePersistedState from "~/hooks/usePersistedState";
import useRequest from "~/hooks/useRequest";
import DocumentMenu from "~/menus/DocumentMenu";
import { client } from "~/utils/ApiClient";
import { AuthorizationError, NotFoundError } from "~/utils/errors";

const pageSize = 20;
const rosterSize = 8;
const collectionsPerBatch = 3;
const treeIndent = 15;
const maxAncestorRails = 3;
const roles: SharingRole[] = ["manage", "edit", "view"];
const documentColumns = [30, 20, 20, 10, 10, 10];
const permissionDocumentColumns = [27, 11, 18, 19, 8, 8, 9];
const creatorLabel = korean["Creator"];
const documentOnlyLabel = "문서 권한만 표시";
const permissionReadOnlyLabel = "권한 조회 전용";
const documentCellPadding = 8;
const documentActionWidth = 44;
const compactPermissionLayout = "(max-width: 730px)";
const SharingRefreshContext = createContext(0);
const sharingMutationPaths = new Set([
  "/collections.create",
  "/collections.update",
  "/collections.archive",
  "/collections.restore",
  "/collections.delete",
  "/collections.add_user",
  "/collections.remove_user",
  "/collections.add_group",
  "/collections.remove_group",

  "/documents.create",
  "/documents.update",
  "/documents.duplicate",
  "/documents.import",
  "/documents.move",
  "/documents.archive",
  "/documents.unpublish",
  "/documents.restore",
  "/documents.delete",
  "/documents.permanent_delete",
  "/documents.add_user",
  "/documents.remove_user",
  "/documents.add_group",
  "/documents.remove_group",
  "/shares.create",
  "/shares.update",
  "/shares.revoke",
]);

/**
 * Switch between the existing created-documents list and its sharing overview.
 *
 * @param props the existing documents list.
 * @returns the selected view and its controls.
 */
export function CreatedDocumentsView({ children }: { children: ReactNode }) {
  const user = useCurrentUser();
  const [view, setView] = usePersistedState<"list" | "sharing">(
    `home-created-view-${user.id}`,
    "list"
  );
  const showingSharing = view === "sharing";

  return (
    <>
      <Toolbar lang="ko">
        <ViewButtons role="group" aria-label={korean["Created by me"]}>
          <Control
            type="button"
            aria-pressed={!showingSharing}
            onClick={() => setView("list")}
          >
            {korean["Document list"]}
          </Control>
          <Control
            type="button"
            aria-pressed={showingSharing}
            onClick={() => setView("sharing")}
          >
            {korean["Sharing overview"]}
          </Control>
        </ViewButtons>
      </Toolbar>
      {showingSharing ? <SharingRows key={user.id} infiniteScroll /> : children}
    </>
  );
}

/**
 * Show permissions for one collection or for all visible collections.
 *
 * @param props the selection, available collections and picker.
 * @returns the summary and paged document permissions.
 */
export function CollectionPermissionsOverview({
  collection,
  collections,
  collectionPicker,
  refreshScope,
}: {
  collection?: SharingCollection;
  collections: SharingCollection[];
  collectionPicker: ReactNode;
  refreshScope: () => Promise<unknown>;
}) {
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let refreshCollectionScope = false;
    const unsubscribe = client.subscribeToSuccessfulPosts((path) => {
      if (sharingMutationPaths.has(path)) {
        refreshCollectionScope ||= !path.startsWith("/shares.");
        clearTimeout(timeout);
        timeout = setTimeout(() => {
          setRefresh((value) => value + 1);
          if (refreshCollectionScope) {
            refreshCollectionScope = false;
            void refreshScope();
          }
        }, 150);
      }
    });
    return () => {
      unsubscribe();
      clearTimeout(timeout);
    };
  }, [refreshScope]);

  return (
    <div lang="ko">
      <section aria-label="컬렉션 선택">
        <SectionHeading>컬렉션 선택</SectionHeading>
        <Summary>
          <SummaryHeader>
            {collectionPicker}
            {collection && !collection.canInspectPermissions && (
              <Secondary>{documentOnlyLabel}</Secondary>
            )}
            {collection?.permissionReadOnly && (
              <Secondary>{permissionReadOnlyLabel}</Secondary>
            )}
            {collection?.canOpen && (
              <CollectionSummaryLink to={collection.path}>
                컬렉션 열기
              </CollectionSummaryLink>
            )}
          </SummaryHeader>
        </Summary>
      </section>
      <SharingRefreshContext.Provider value={refresh}>
        <PermissionScope
          key={collection?.id ?? "all"}
          collection={collection}
          collections={collections}
        />
      </SharingRefreshContext.Provider>
    </div>
  );
}

function useSharingRequest<T>(fetch: () => Promise<T>) {
  const refresh = useContext(SharingRefreshContext);
  const observedRefresh = useRef(refresh);
  const result = useRequest(fetch, true);
  const { loading, request } = result;

  useEffect(() => {
    if (!loading && observedRefresh.current !== refresh) {
      observedRefresh.current = refresh;
      void request();
    }
  }, [loading, refresh, request]);

  return result;
}

function PermissionScope({
  collection,
  collections,
}: {
  collection?: SharingCollection;
  collections: SharingCollection[];
}) {
  const collectionId = collection?.id;
  const fetchTotals = useCallback(
    () =>
      client.post<{ data: SharingDocumentTotals }>("/documents.sharingTotals", {
        collectionId,
      }),
    [collectionId]
  );
  const { data, error, request } = useSharingRequest(fetchTotals);
  const totals = data?.data;

  return (
    <>
      <OverviewSection aria-label="전체 요약">
        <SectionHeading>전체 요약</SectionHeading>
        {error ? (
          <RequestError onRetry={request} />
        ) : !totals ? (
          <Loading />
        ) : (
          <>
            <TotalsGrid aria-label="공개 상태 및 권한별 문서 수">
              <TotalItem count={totals.published}>
                <Status $published>
                  <GlobeIcon size={14} aria-hidden />
                  공개
                </Status>
              </TotalItem>
              {roles.map((role) => (
                <TotalItem key={role} count={totals[role]}>
                  <WorkspaceAccess value={role} />
                </TotalItem>
              ))}
            </TotalsGrid>
            <Secondary>
              해당 권한을 가진 사람이 있는 문서를 권한별로 집계합니다.
            </Secondary>
          </>
        )}
      </OverviewSection>
      {collection?.canInspectPermissions && (
        <OverviewSection aria-label="컬렉션 권한">
          <SectionHeading>컬렉션 권한</SectionHeading>
          <Summary>
            <CollectionSummary collectionId={collection.id} />
          </Summary>
        </OverviewSection>
      )}
      <DocumentsToolbar>
        <SectionHeading>문서별 권한</SectionHeading>
      </DocumentsToolbar>
      {collectionId ? (
        <SharingRows collectionId={collectionId} />
      ) : (
        <>
          {!!collections.length && (
            <GroupedCollectionPermissions collections={collections} />
          )}
          {totals?.hasIndividualDocuments && (
            <OverviewSection aria-label="개별 문서">
              <SectionHeading>개별 문서</SectionHeading>
              <GroupDocuments>
                <SharingRows collectionId={individualSharingScope} />
              </GroupDocuments>
            </OverviewSection>
          )}
          {!collections.length && totals && !totals.hasIndividualDocuments && (
            <Empty>표시할 문서가 없습니다.</Empty>
          )}
        </>
      )}
    </>
  );
}

function TotalItem({
  count,
  children,
}: {
  count: number;
  children: ReactNode;
}) {
  return (
    <div>
      <dt>{children}</dt>
      <dd>
        {count.toLocaleString("ko-KR")}
        <span>개</span>
      </dd>
    </div>
  );
}

interface CollectionSectionRequest {
  status: "loading" | "ready" | "error";
  retry: () => void;
}

type CollectionSection = "summary" | "documents";
type ReportCollectionRequest = (
  collectionId: string,
  section: CollectionSection,
  request: CollectionSectionRequest
) => void;

function GroupedCollectionPermissions({
  collections,
}: {
  collections: SharingCollection[];
}) {
  const [visibleCount, setVisibleCount] = useState(collectionsPerBatch);
  const [requests, setRequests] = useState<
    Record<string, Partial<Record<CollectionSection, CollectionSectionRequest>>>
  >({});
  const visibleCollections = collections.slice(0, visibleCount);
  const visibleRequests = visibleCollections.flatMap(
    ({ id, canInspectPermissions }) => [
      ...(canInspectPermissions ? [requests[id]?.summary] : []),
      requests[id]?.documents,
    ]
  );
  const loading = visibleRequests.some(
    (request) => !request || request.status === "loading"
  );
  const failed = visibleRequests.filter(
    (request) => request?.status === "error"
  );
  const hasMore = visibleCount < collections.length;
  const reportRequest = useCallback<ReportCollectionRequest>(
    (collectionId, section, request) => {
      setRequests((previous) => ({
        ...previous,
        [collectionId]: { ...previous[collectionId], [section]: request },
      }));
    },
    []
  );
  const loadNext = useCallback(() => {
    setVisibleCount((count) =>
      count === visibleCount
        ? Math.min(count + collectionsPerBatch, collections.length)
        : count
    );
  }, [collections.length, visibleCount]);

  return (
    <>
      <GroupedCollections>
        {visibleCollections.map((collection) => (
          <GroupedCollection key={collection.id} aria-label={collection.name}>
            <GroupedCollectionBody>
              <GroupedCollectionOverview>
                <GroupedCollectionHeading>
                  <GroupedCollectionTitle
                    to={collection.canOpen ? collection.path : undefined}
                    $accent={
                      collection.color?.startsWith("#") &&
                      isHexColor(collection.color)
                        ? collection.color
                        : colorPalette[0]
                    }
                  >
                    <CollectionIcon collection={collection} size={18} />
                    <span>
                      {collection.name}
                      {!collection.canInspectPermissions && (
                        <Secondary>{documentOnlyLabel}</Secondary>
                      )}
                      {collection.permissionReadOnly && (
                        <Secondary>{permissionReadOnlyLabel}</Secondary>
                      )}
                    </span>
                  </GroupedCollectionTitle>
                </GroupedCollectionHeading>
                {collection.canInspectPermissions && (
                  <CollectionSummary
                    collectionId={collection.id}
                    alignWithDocuments
                    onRequestStatus={reportRequest}
                  />
                )}
              </GroupedCollectionOverview>
              <GroupDocuments>
                <SharingRows
                  collectionId={collection.id}
                  onRequestStatus={reportRequest}
                />
              </GroupDocuments>
            </GroupedCollectionBody>
          </GroupedCollection>
        ))}
      </GroupedCollections>
      {loading ? (
        <LoadMoreFooter role="status">컬렉션 불러오는 중</LoadMoreFooter>
      ) : failed.length ? (
        <LoadMoreFooter>
          <span role="alert">일부 컬렉션을 불러오지 못했습니다.</span>
          <LoadMoreControl
            type="button"
            onClick={() => failed.forEach((request) => request?.retry())}
          >
            다시 시도
          </LoadMoreControl>
        </LoadMoreFooter>
      ) : hasMore ? (
        typeof IntersectionObserver === "undefined" ? (
          <LoadMoreFooter>
            <LoadMoreControl type="button" onClick={loadNext}>
              <DisclosureIcon size={16} aria-hidden />
              컬렉션 더 보기
            </LoadMoreControl>
          </LoadMoreFooter>
        ) : (
          <LoadMoreTrigger onReach={loadNext} />
        )
      ) : visibleCount > collectionsPerBatch ? (
        <LoadMoreFooter role="status">
          모든 컬렉션을 표시했습니다.
        </LoadMoreFooter>
      ) : null}
    </>
  );
}

function LoadMoreTrigger({ onReach }: { onReach: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const isNearEnd = useOnScreen(ref, { rootMargin: "0px 0px 240px 0px" });

  useEffect(() => {
    if (isNearEnd) {
      onReach();
    }
  }, [isNearEnd, onReach]);

  return <div ref={ref} aria-hidden style={{ height: 1 }} />;
}

function CollectionSummary({
  collectionId,
  alignWithDocuments,
  onRequestStatus,
}: {
  collectionId: string;
  alignWithDocuments?: boolean;
  onRequestStatus?: ReportCollectionRequest;
}) {
  const fetchSummary = useCallback(
    () =>
      client.post<{ data: SharingOverviewTarget }>(
        "/collections.sharingOverview",
        { id: collectionId }
      ),
    [collectionId]
  );
  const { data, error, loading, request } = useSharingRequest(fetchSummary);
  const item = data?.data;
  const status = loading
    ? "loading"
    : error
      ? "error"
      : item
        ? "ready"
        : "loading";
  useEffect(() => {
    onRequestStatus?.(collectionId, "summary", { status, retry: request });
  }, [collectionId, onRequestStatus, request, status]);
  const Details = alignWithDocuments ? AlignedSummaryDetails : SummaryDetails;
  return (
    <>
      {error ? (
        <RequestError onRetry={request} />
      ) : !item ? (
        <Loading />
      ) : (
        <Details>
          <div>
            <dt>{creatorLabel}</dt>
            <dd>
              <CreatorName name={item.creatorName} />
            </dd>
          </div>
          <div>
            <dt>{korean["Workspace-wide"]}</dt>
            <dd>
              <WorkspaceAccess value={item.workspaceAccess} />
            </dd>
          </div>
          <div>
            <dt>{korean["Web publication"]}</dt>
            <dd>
              <Publication state={item.publication} showSource={false} />
            </dd>
          </div>
          {roles.map((role) => (
            <div key={role}>
              <dt>{sharingLabels.role[role]}</dt>
              <dd>
                <Count item={item} role={role} isCollection />
              </dd>
            </div>
          ))}
        </Details>
      )}
    </>
  );
}

const sharingLabels = {
  role: {
    manage: korean["Manage"],
    edit: korean["Edit"],
    view: korean["View only"],
  },
  source: {
    creator: korean["Created the document"],
    workspaceAdmin: korean["Workspace admin"],
    workspace: korean["Workspace default access"],
    collection: korean["Access inherited from collection"],
    collectionGrant: "컬렉션에서 부여",
    parent: korean["Access inherited from a parent document"],
    document: korean["Directly shared on the document"],
  },
  publication: {
    collection: korean["Published through the collection"],
    parent: korean["Published through a parent document"],
  },
};

function peopleCount(count: number) {
  return korean["{{ count }} people"].replace(
    "{{ count }}",
    count.toLocaleString("ko-KR")
  );
}

function CreatorName({ name }: { name?: string | null }) {
  return <>{name || <Muted>확인 불가</Muted>}</>;
}

function SharingRows({
  collectionId,
  onRequestStatus,
  infiniteScroll = false,
}: {
  collectionId?: string;
  onRequestStatus?: ReportCollectionRequest;
  infiniteScroll?: boolean;
}) {
  const fetchPage = useCallback(
    (offset: number) =>
      client.post<{ data: SharingOverviewRow[]; hasMore: boolean }>(
        "/documents.sharingOverview",
        { collectionId, offset, limit: pageSize }
      ),
    [collectionId]
  );
  const refresh = useContext(SharingRefreshContext);
  const [page, setPage] = useState<{
    rows: SharingOverviewRow[];
    hasMore: boolean;
  }>();
  const [status, setStatus] = useState<
    "loading" | "ready" | "error" | "loading-more" | "more-error"
  >("loading");
  const nextOffset = useRef(pageSize);
  const latestRequest = useRef(0);
  const appending = useRef(false);
  const isMounted = useIsMounted();
  const rows = page?.rows ?? [];
  const rowIds = new Set(rows.map(({ id }) => id));
  const isTree = !!collectionId && collectionId !== individualSharingScope;
  const autoLoad =
    infiniteScroll && typeof IntersectionObserver !== "undefined";
  const isLoading = status === "loading" || status === "loading-more";

  const handleRefresh = useCallback(async () => {
    const requestId = ++latestRequest.current;
    setStatus("loading");
    try {
      const pages = await Promise.all(
        Array.from({ length: nextOffset.current / pageSize }, (_, index) =>
          fetchPage(index * pageSize)
        )
      );
      if (isMounted() && latestRequest.current === requestId) {
        const byId = new Map(
          pages.flatMap(({ data }) => data.map((row) => [row.id, row] as const))
        );
        setPage({
          rows: [...byId.values()],
          hasMore: pages[pages.length - 1]?.hasMore ?? false,
        });
        setStatus("ready");
      }
    } catch (error) {
      if (isMounted() && latestRequest.current === requestId) {
        if (
          error instanceof AuthorizationError ||
          error instanceof NotFoundError
        ) {
          setPage(undefined);
        }
        setStatus("error");
      }
    }
  }, [fetchPage, isMounted]);

  useEffect(() => {
    void handleRefresh();
  }, [handleRefresh, refresh]);

  const collectionStatus =
    status === "loading" || status === "error" ? status : "ready";
  useEffect(() => {
    if (collectionId) {
      onRequestStatus?.(collectionId, "documents", {
        status: collectionStatus,
        retry: handleRefresh,
      });
    }
  }, [collectionId, collectionStatus, handleRefresh, onRequestStatus]);

  const handleLoadMore = async () => {
    if (
      appending.current ||
      !page?.hasMore ||
      status === "loading" ||
      status === "error"
    ) {
      return;
    }

    appending.current = true;
    const requestId = ++latestRequest.current;
    setStatus("loading-more");

    try {
      const nextPage = await fetchPage(nextOffset.current);
      appending.current = false;
      if (isMounted() && latestRequest.current === requestId) {
        nextOffset.current += pageSize;
        setPage({
          rows: [...rows, ...nextPage.data.filter(({ id }) => !rowIds.has(id))],
          hasMore: nextPage.hasMore,
        });
        setStatus("ready");
      }
    } catch (error) {
      appending.current = false;
      if (isMounted() && latestRequest.current === requestId) {
        if (
          error instanceof AuthorizationError ||
          error instanceof NotFoundError
        ) {
          setPage(undefined);
          setStatus("error");
        } else {
          setStatus("more-error");
        }
      }
    }
  };

  return (
    <>
      {!page ? (
        status === "error" ? (
          <RequestError onRetry={handleRefresh} />
        ) : (
          <Loading />
        )
      ) : !rows.length ? (
        <Empty>
          {collectionId
            ? "표시할 문서가 없습니다."
            : korean["You haven’t created any documents yet"]}
        </Empty>
      ) : (
        <Table
          lang="ko"
          role="table"
          aria-label={korean["Sharing overview"]}
          data-document-tree={isTree ? "" : undefined}
          data-document-actions={collectionId ? "" : undefined}
        >
          <colgroup>
            {documentColumns.map((width, index) => (
              <col key={index} style={{ width: `${width}%` }} />
            ))}
          </colgroup>
          <thead role="rowgroup">
            <tr role="row">
              <th scope="col" role="columnheader">
                {korean["Document"]}
              </th>
              {collectionId && (
                <th scope="col" role="columnheader">
                  {creatorLabel}
                </th>
              )}
              <th scope="col" role="columnheader">
                {korean["Workspace-wide"]}
              </th>
              <th scope="col" role="columnheader">
                {korean["Web publication"]}
              </th>
              {roles.map((role) => (
                <th scope="col" role="columnheader" key={role}>
                  {sharingLabels.role[role]}
                </th>
              ))}
              {collectionId && (
                <th
                  scope="col"
                  role="columnheader"
                  aria-label={korean["Document options"]}
                />
              )}
            </tr>
          </thead>
          <tbody role="rowgroup">
            {rows.map((item, index) => (
              <tr role="row" key={item.id}>
                <DocumentCell role="cell">
                  <SharingDocumentTitle
                    item={item}
                    followingHierarchy={rows[index + 1]?.hierarchy}
                    showCollection={!collectionId}
                    showParent={
                      !!item.hierarchy && !rowIds.has(item.hierarchy.parentId)
                    }
                  />
                </DocumentCell>
                {collectionId && (
                  <td role="cell">
                    <MobileLabel aria-hidden>{creatorLabel}</MobileLabel>
                    <CreatorName name={item.creatorName} />
                  </td>
                )}
                <td role="cell">
                  <MobileLabel aria-hidden>
                    {korean["Workspace-wide"]}
                  </MobileLabel>
                  <WorkspaceAccess value={item.workspaceAccess} />
                </td>
                <td role="cell">
                  <MobileLabel aria-hidden>
                    {korean["Web publication"]}
                  </MobileLabel>
                  <Publication state={item.publication} />
                </td>
                {roles.map((role) => (
                  <td role="cell" key={role}>
                    <MobileLabel aria-hidden>
                      {sharingLabels.role[role]}
                    </MobileLabel>
                    <Count
                      item={item}
                      role={role}
                      collectionId={collectionId}
                    />
                  </td>
                ))}
                {collectionId && (
                  <td role="cell" data-row-action>
                    {item.canOpen !== false && (
                      <DocumentMenu
                        documentId={item.id}
                        align="end"
                        ariaLabel={`${item.title || korean["Untitled"]} · ${korean["Document options"]}`}
                      />
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {collectionId && rows.some(({ counts }) => !counts) && (
        <RestrictedNote>
          편집 권한이 있는 문서에서 인원 수와 명단을 볼 수 있습니다.
        </RestrictedNote>
      )}
      {page && status === "error" && <RequestError onRetry={handleRefresh} />}
      {page?.hasMore && status !== "error" ? (
        autoLoad && status === "ready" ? (
          <LoadMoreTrigger onReach={handleLoadMore} />
        ) : (
          <LoadMoreFooter lang="ko">
            {status === "more-error" && (
              <span role="alert">문서를 더 불러오지 못했습니다.</span>
            )}
            {autoLoad && isLoading ? (
              <span role="status">문서 불러오는 중</span>
            ) : (
              <LoadMoreControl
                type="button"
                aria-busy={isLoading}
                aria-disabled={isLoading}
                onClick={handleLoadMore}
              >
                <DisclosureIcon size={16} aria-hidden />
                {isLoading
                  ? "문서 불러오는 중"
                  : status === "more-error"
                    ? "다시 시도"
                    : "문서 더 보기"}
              </LoadMoreControl>
            )}
          </LoadMoreFooter>
        )
      ) : autoLoad && status === "ready" && nextOffset.current > pageSize ? (
        <LoadMoreFooter lang="ko" role="status">
          모든 문서를 표시했습니다.
        </LoadMoreFooter>
      ) : null}
    </>
  );
}

function SharingDocumentTitle({
  item,
  followingHierarchy,
  showCollection,
  showParent,
}: {
  item: SharingOverviewRow;
  followingHierarchy?: SharingOverviewRow["hierarchy"];
  showCollection: boolean;
  showParent: boolean;
}) {
  const { hierarchy } = item;
  const title = item.title || korean["Untitled"];
  const parentTitle =
    hierarchy && (hierarchy.parentTitle || korean["Untitled"]);
  const ancestorLines = hierarchy?.ancestorLines.slice(-maxAncestorRails) ?? [];
  const stemIndent =
    followingHierarchy?.parentId === item.id
      ? Math.min(followingHierarchy.ancestorLines.length, maxAncestorRails)
      : undefined;
  const subtitle = [
    showParent && parentTitle && `상위 문서 · ${parentTitle}`,
    showCollection && item.collectionName,
    item.draft && korean["Draft"],
    item.permissionReadOnly && permissionReadOnlyLabel,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <>
      {(hierarchy || stemIndent !== undefined) && (
        <TreeGuides aria-hidden>
          {ancestorLines.map((continues, level) => (
            <TreeRail key={level} $continues={continues} />
          ))}
          {hierarchy && <TreeBranch $continues={hierarchy.continues} />}
          {stemIndent !== undefined && <TreeStem $indent={stemIndent} />}
        </TreeGuides>
      )}
      <DocumentLink
        to={item.canOpen === false ? undefined : item.path}
        $indent={hierarchy ? ancestorLines.length + 1 : 0}
        aria-label={
          parentTitle ? `${title} · 상위 문서 ${parentTitle}` : undefined
        }
      >
        <DocumentIcon size={17} aria-hidden />
        <span>
          {title}
          {subtitle && <Secondary>{subtitle}</Secondary>}
        </span>
      </DocumentLink>
    </>
  );
}

function WorkspaceAccess({
  value,
}: {
  value: SharingOverviewTarget["workspaceAccess"];
}) {
  if (value === "restricted") {
    return <Muted>{korean["Restricted"]}</Muted>;
  }
  if (value === "none") {
    return <Muted>{korean["Not granted"]}</Muted>;
  }
  const Icon = workspaceRoleAppearance[value].icon;
  return (
    <AccessBadge $role={value}>
      <Icon size={14} aria-hidden />
      {sharingLabels.role[value]}
    </AccessBadge>
  );
}

function Publication({
  state,
  showSource = true,
}: {
  state: WebPublication;
  showSource?: boolean;
}) {
  const { publication } = sharingLabels;
  switch (state) {
    case "restricted":
      return <Muted>{korean["Restricted"]}</Muted>;
    case "unpublished":
      return <Status>{korean["Not published on the web"]}</Status>;
    case "blocked":
      return <Status>{korean["Web publication blocked"]}</Status>;
    default:
      return (
        <>
          <Status $published>
            <GlobeIcon size={14} aria-hidden />
            {korean["Published on the web"]}
          </Status>
          {showSource && state !== "document" && (
            <Secondary>{publication[state]}</Secondary>
          )}
        </>
      );
  }
}

interface CountProps {
  item: SharingOverviewTarget;
  role: SharingRole;
  collectionId?: string;
  isCollection?: boolean;
}

function Count({ item, role, collectionId, isCollection }: CountProps) {
  const [open, setOpen] = useState(false);
  if (!item.counts) {
    return (
      <Muted
        aria-label={korean["Permission details restricted"]}
        title={korean["Permission details restricted"]}
      >
        —
      </Muted>
    );
  }
  const count = item.counts[role];
  if (!count) {
    return <Muted>{peopleCount(0)}</Muted>;
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger>
        <CountButton
          type="button"
          aria-label={`${item.title || korean["Untitled"]} · ${sharingLabels.role[role]} · ${peopleCount(count)}`}
        >
          {peopleCount(count)}
        </CountButton>
      </PopoverTrigger>
      <RosterContent
        lang="ko"
        align="end"
        width={300}
        collisionPadding={10}
        aria-label={`${item.title || korean["Untitled"]} · ${sharingLabels.role[role]}`}
      >
        {open && (
          <Roster
            item={item}
            role={role}
            collectionId={collectionId}
            isCollection={isCollection}
            onClose={() => setOpen(false)}
          />
        )}
      </RosterContent>
    </Popover>
  );
}

function Roster({
  item,
  role,
  collectionId,
  isCollection,
  onClose,
}: CountProps & {
  onClose: () => void;
}) {
  const { role: roleLabels, source } = sharingLabels;
  const [offset, setOffset] = useState(0);
  return (
    <RosterPage
      key={offset}
      item={item}
      role={role}
      collectionId={collectionId}
      isCollection={isCollection}
      offset={offset}
    >
      {(data, status) => (
        <>
          <RosterHeader>
            <div>
              <strong>
                {roleLabels[role]} ·{" "}
                {peopleCount(data?.total ?? item.counts?.[role] ?? 0)}
              </strong>
              <Secondary>{item.title || korean["Untitled"]}</Secondary>
            </div>
            <Control type="button" onClick={onClose}>
              {korean["Close"]}
            </Control>
          </RosterHeader>
          {status}
          {data && (
            <>
              {data.data.length ? (
                <People>
                  {data.data.map((person) => (
                    <Person key={person.id}>
                      <Initial aria-hidden>
                        {Array.from(person.name)[0]}
                      </Initial>
                      <strong>{person.name}</strong>
                      <Secondary>
                        {person.groupName
                          ? `${person.groupName} · ${source[person.source]}`
                          : source[person.source]}
                      </Secondary>
                    </Person>
                  ))}
                </People>
              ) : (
                <Secondary>
                  {korean["No people have this permission"]}
                </Secondary>
              )}
              {(offset > 0 || data.total > rosterSize) && (
                <Paging>
                  <Control
                    type="button"
                    disabled={offset === 0}
                    onClick={() => setOffset(offset - rosterSize)}
                  >
                    {korean["Previous"]}
                  </Control>
                  <Control
                    type="button"
                    disabled={offset + rosterSize >= data.total}
                    onClick={() => setOffset(offset + rosterSize)}
                  >
                    {korean["Next"]}
                  </Control>
                </Paging>
              )}
            </>
          )}
        </>
      )}
    </RosterPage>
  );
}

interface RosterResponse {
  data: SharingOverviewMember[];
  total: number;
}

function RosterPage({
  item,
  role,
  collectionId,
  isCollection,
  offset,
  children,
}: CountProps & {
  offset: number;
  children: (data: RosterResponse | undefined, status: ReactNode) => ReactNode;
}) {
  const fetchPage = useCallback(
    () =>
      client.post<RosterResponse>(
        isCollection
          ? "/collections.sharingMembers"
          : "/documents.sharingMembers",
        {
          id: item.id,
          role,
          collectionId,
          offset,
          limit: rosterSize,
        }
      ),
    [item.id, role, collectionId, isCollection, offset]
  );
  const { data, error, request } = useRequest(fetchPage, true);
  return (
    <>
      {children(
        error ? undefined : data,
        error ? <RequestError onRetry={request} /> : !data ? <Loading /> : null
      )}
    </>
  );
}

function RequestError({ onRetry }: { onRetry: () => void }) {
  return (
    <Empty>
      <span role="alert">{korean["Something went wrong"]}</span>{" "}
      <Control type="button" onClick={onRetry}>
        {korean["Click to retry"]}
      </Control>
    </Empty>
  );
}

function Loading() {
  return (
    <Empty>
      <span role="status">{korean["Loading"]}</span>
    </Empty>
  );
}

const Toolbar = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin: 14px 0;
`;

const DocumentsToolbar = styled(Toolbar)`
  margin: 24px 0 10px;
`;

const SectionHeading = styled.h2`
  margin: 0;
  font-size: 16px;
  font-weight: 600;
`;

const OverviewSection = styled.section`
  margin-top: 20px;
`;

const TotalsGrid = styled.dl`
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
  margin: 10px 0 6px;

  > div {
    min-width: 0;
    padding: 11px 12px 12px;
    border: 1px solid ${s("divider")};
    border-radius: 6px;
    background: ${s("background")};
  }
  dd {
    display: flex;
    align-items: baseline;
    flex-wrap: wrap;
    column-gap: 4px;
    margin: 5px 0 0;
    color: ${s("text")};
    font-size: 24px;
    line-height: 1.2;
    font-weight: 650;
    font-variant-numeric: tabular-nums;
    overflow-wrap: anywhere;
  }
  dd > span {
    color: ${s("textSecondary")};
    font-size: 12px;
    font-weight: 500;
  }

  @media (max-width: 820px) {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
`;

const Summary = styled.div`
  margin-top: 10px;
  padding: 13px 14px;
  border: 1px solid ${s("divider")};
  border-radius: 6px;
`;

const SummaryHeader = styled.div`
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 3px 10px;
`;

const GroupedCollections = styled.div`
  display: grid;
  gap: 24px;
`;

const GroupedCollection = styled.section`
  min-width: 0;
  border: 1px solid ${s("divider")};
  border-radius: 8px;
  background: ${s("background")};
`;

const GroupedCollectionOverview = styled.div`
  display: grid;
  grid-template-columns: ${permissionDocumentColumns[0]}% minmax(0, 1fr);
  align-items: center;

  @media not all and ${compactPermissionLayout} {
    padding-inline-end: ${documentActionWidth}px;
  }
  @media ${compactPermissionLayout} {
    grid-template-columns: minmax(0, 1fr);
    row-gap: 8px;
  }
`;

const GroupedCollectionHeading = styled.h3`
  min-width: 0;
  margin: 0;
  padding-inline-end: ${documentCellPadding}px;
  font-size: 15px;
  font-weight: 650;

  @media ${compactPermissionLayout} {
    padding-inline-end: 0;
  }
`;

const GroupedCollectionTitle = styled(OverviewLink)<{ $accent: string }>`
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 44px;
  padding: 8px 10px;
  border-inline-start: 3px solid ${({ $accent }) => $accent};
  border-radius: 6px;
  background: ${({ $accent, theme }) =>
    rgba($accent, theme.isDark ? 0.16 : 0.1)};
  color: ${s("text")};
  text-decoration: none;

  &[href]:hover > span {
    text-decoration: underline;
  }
  &:focus-visible {
    outline: 2px solid ${s("link")};
    outline-offset: 2px;
  }
  svg {
    flex: none;
  }
  span {
    min-width: 0;
    overflow-wrap: anywhere;
  }
`;

const GroupedCollectionBody = styled.div`
  padding: 12px 13px 4px;
`;

const GroupDocuments = styled.div`
  margin-top: 8px;
`;

const CollectionSummaryLink = styled(Link)`
  color: ${s("link")};
  font-size: 12px;
  text-decoration: none;
  &:hover {
    text-decoration: underline;
  }
`;

const SummaryDetails = styled.dl`
  display: grid;
  grid-template-columns:
    minmax(0, 1fr) repeat(2, minmax(0, 1.5fr))
    repeat(3, minmax(0, 1fr));
  margin: 12px 0 0;
  gap: 10px;

  dt {
    color: ${s("textSecondary")};
    font-size: 12px;
  }
  dd {
    display: flex;
    align-items: center;
    min-height: 32px;
    margin: 1px 0 0;
    font-size: 13px;
  }

  > div {
    min-width: 0;
    overflow-wrap: anywhere;
  }

  @media ${compactPermissionLayout} {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
`;

const AlignedSummaryDetails = styled(SummaryDetails)`
  margin: 0;

  @media not all and ${compactPermissionLayout} {
    grid-template-columns: ${permissionDocumentColumns
      .slice(1)
      .map((width) => `minmax(0, ${width}fr)`)
      .join(" ")};
    gap: 0;

    > div {
      padding-inline: ${documentCellPadding}px;
    }
  }
`;

const Control = styled.button`
  padding: 4px 9px;
  min-height: 30px;
  border: 1px solid ${s("divider")};
  border-radius: 5px;
  background: ${s("background")};
  color: ${s("text")};
  font: inherit;
  font-size: 13px;
  cursor: var(--pointer);

  &:disabled {
    opacity: 0.5;
    cursor: default;
  }
  &:hover:not(:disabled) {
    background: ${s("sidebarBackground")};
  }
`;

const ViewButtons = styled.div`
  display: inline-flex;
  gap: 2px;
  padding: 2px;
  border-radius: 7px;
  background: ${s("sidebarBackground")};

  ${Control}[aria-pressed="false"] {
    background: transparent;
    border-color: transparent;
    color: ${s("textSecondary")};
  }
  ${Control}[aria-pressed="true"] {
    font-weight: 600;
  }
`;

const Secondary = styled.span`
  display: block;
  color: ${s("textSecondary")};
  font-size: 12px;
  font-weight: 400;
  overflow-wrap: anywhere;
`;

const MobileLabel = styled(Secondary)`
  display: none;
`;

const RestrictedNote = styled(Secondary)`
  margin-top: 10px;
`;

const Table = styled.table`
  width: 100%;
  border-spacing: 0;
  table-layout: fixed;
  text-align: left;
  font-size: 13px;

  th,
  td {
    border-bottom: 1px solid ${s("divider")};
    padding: ${documentCellPadding}px;
    overflow-wrap: anywhere;
  }
  th {
    background: ${s("sidebarBackground")};
    color: ${s("textSecondary")};
    font-size: 12px;
    font-weight: 600;
  }
  th:nth-child(1) {
    border-radius: 6px 0 0 0;
  }
  th:last-child {
    border-radius: 0 6px 0 0;
  }
  td {
    height: 55px;
  }

  &[data-document-tree] tbody :is(tr, td) {
    border-bottom: 0;
  }

  @media not all and ${compactPermissionLayout} {
    &[data-document-actions],
    &[data-document-actions] thead,
    &[data-document-actions] tbody {
      display: block;
    }
    &[data-document-actions] colgroup {
      display: none;
    }
    &[data-document-actions] tr {
      display: grid;
      grid-template-columns:
        ${permissionDocumentColumns
          .map((width) => `minmax(0, ${width}fr)`)
          .join(" ")}
        ${documentActionWidth}px;
    }
    &[data-document-actions] td {
      height: auto;
      min-height: 55px;
      align-content: center;
    }
  }

  td[data-row-action] {
    text-align: end;
    padding-inline: 4px;
  }

  @media ${compactPermissionLayout} {
    &,
    tbody,
    tr {
      display: block;
    }
    colgroup {
      display: none;
    }
    thead {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
    }
    tbody tr {
      display: grid;
      grid-template-columns: repeat(6, minmax(0, 1fr));
      padding: 8px 0;
      border-bottom: 1px solid ${s("divider")};
    }
    tbody td {
      height: auto;
      border: 0;
      padding: 4px;
    }
    tbody td:first-child {
      grid-column: span 6;
    }
    tbody td:nth-child(2),
    tbody td:nth-child(3) {
      grid-column: span 3;
    }
    tbody td:nth-child(n + 4) {
      grid-column: span 2;
      text-align: left;
    }
    &[data-document-actions] tbody td:first-child {
      grid-column: 1 / -1;
      grid-row: 1;
      padding-inline-end: ${documentActionWidth}px;
    }
    &[data-document-actions] tbody td:nth-child(2),
    &[data-document-actions] tbody td:nth-child(3) {
      grid-column: span 2;
    }
    tbody td[data-row-action] {
      grid-column: 5 / -1;
      grid-row: 1;
      justify-self: end;
      align-self: start;
    }
    ${MobileLabel} {
      display: block;
    }
  }
`;

const DocumentCell = styled.td`
  position: relative;
`;

const TreeGuides = styled.span`
  position: absolute;
  display: flex;
  inset-block: 0;
  inset-inline-start: 8px;
  pointer-events: none;
  @media (max-width: 730px) {
    inset-inline-start: 4px;
  }
`;

const TreeRail = styled.span<{ $continues: boolean }>`
  position: relative;
  width: ${treeIndent}px;
  &::before {
    content: "";
    position: absolute;
    inset-block: 0;
    inset-inline-start: 7px;
    border-inline-start: 1px solid
      ${({ $continues, theme }) => ($continues ? theme.divider : "transparent")};
  }
`;

const TreeBranch = styled(TreeRail)`
  &::before {
    inset-block-end: ${({ $continues }) => ($continues ? "0" : "50%")};
    border-color: ${s("divider")};
  }
  &::after {
    content: "";
    position: absolute;
    inset-block-start: 50%;
    inset-inline-start: 7px;
    width: 7px;
    border-top: 1px solid ${s("divider")};
  }
`;

const TreeStem = styled.span<{ $indent: number }>`
  position: absolute;
  inset-inline-start: ${({ $indent }) => 7 + $indent * treeIndent}px;
  inset-block: calc(50% + 10px) 0;
  border-inline-start: 1px solid ${s("divider")};
`;

function OverviewLink({
  to,
  ...props
}: ComponentPropsWithoutRef<"span"> & { to?: string }) {
  return to ? <Link to={to} {...props} /> : <span {...props} />;
}

const DocumentLink = styled(OverviewLink)<{ $indent?: number }>`
  display: flex;
  align-items: center;
  gap: 7px;
  margin-inline-start: ${({ $indent = 0 }) => $indent * treeIndent}px;
  color: ${s("text")};
  font-weight: 600;
  text-decoration: none;

  &[href]:hover {
    text-decoration: underline;
  }
  svg {
    flex: none;
    color: ${s("textSecondary")};
  }
`;

const Muted = styled.span`
  color: ${s("textSecondary")};
  font-variant-numeric: tabular-nums;
`;

const workspaceRoleAppearance = {
  view: {
    icon: EyeIcon,
    light: ["#254b84", "#eaf1fb"],
    dark: ["#b3ceff", "#24364e"],
  },
  edit: {
    icon: EditIcon,
    light: ["#075c53", "#e5f5f1"],
    dark: ["#99e4d5", "#193a36"],
  },
  manage: {
    icon: ShieldIcon,
    light: ["#5c3986", "#f2ebfa"],
    dark: ["#dbc0ff", "#382950"],
  },
};

const SharingBadge = styled.span`
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  box-sizing: border-box;
  max-inline-size: 100%;
  min-height: 26px;
  padding: 3px 7px;
  border-radius: 5px;
  font-size: 12px;
  font-weight: 600;
  line-height: 1.3;
  text-align: center;
  word-break: keep-all;

  svg {
    flex: none;
  }
`;

const AccessBadge = styled(SharingBadge)<{ $role: SharingRole }>`
  color: ${({ $role, theme }) =>
    workspaceRoleAppearance[$role][theme.isDark ? "dark" : "light"][0]};
  background: ${({ $role, theme }) =>
    workspaceRoleAppearance[$role][theme.isDark ? "dark" : "light"][1]};
`;

const Status = styled(SharingBadge)<{ $published?: boolean }>`
  color: ${({ $published, theme }) =>
    $published ? (theme.isDark ? "#9be5ba" : "#166346") : theme.textSecondary};
  background: ${({ $published, theme }) =>
    $published
      ? theme.isDark
        ? "#203c30"
        : "#eaf6ef"
      : theme.sidebarBackground};
`;

const CountButton = styled.button`
  min-height: 32px;
  padding: 2px 5px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: ${s("link")};
  font: inherit;
  font-size: 13px;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
  cursor: var(--pointer);

  &:hover,
  &[aria-expanded="true"] {
    background: ${s("tableSelectedBackground")};
  }
  @media (pointer: coarse) {
    min-height: 44px;
    min-width: 44px;
  }
`;

const RosterContent = styled(PopoverContent)`
  max-width: calc(100vw - 20px);
  padding: 12px;
`;

const RosterHeader = styled.div`
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 7px;
  border-bottom: 1px solid ${s("divider")};
  overflow-wrap: anywhere;

  ${Control} {
    flex: none;
  }
`;

const People = styled.ul`
  list-style: none;
  margin: 5px 0 0;
  padding: 0;
`;

const Person = styled.li`
  display: grid;
  grid-template-columns: 26px minmax(0, 1fr) minmax(0, 1.6fr);
  gap: 7px;
  align-items: center;
  min-height: 36px;
  font-size: 13px;
  overflow-wrap: anywhere;

  ${Secondary} {
    text-align: right;
  }
`;

const Initial = styled.span`
  display: grid;
  place-items: center;
  height: 26px;
  border-radius: 50%;
  background: ${s("tableSelectedBackground")};
  color: ${s("link")};
`;

const LoadMoreFooter = styled.div`
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 16px 0;
  color: ${s("textSecondary")};
  font-size: 13px;
`;

const LoadMoreControl = styled(Control)`
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 12px;

  &[aria-disabled="true"] {
    opacity: 0.5;
    cursor: default;
  }
`;

const Paging = styled.div`
  display: flex;
  justify-content: flex-end;
  gap: 6px;
  padding: 8px 0;
`;
