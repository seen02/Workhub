import { noop } from "es-toolkit/compat";
import { observer } from "mobx-react";
import * as React from "react";
import { useTranslation } from "react-i18next";
import styled from "styled-components";
import breakpoint from "styled-components-breakpoint";
import { s } from "@shared/styles";
import { SubscriptionType, UserPreference } from "@shared/types";
import type Document from "~/models/Document";
import type Template from "~/models/Template";
import { DropdownMenu } from "~/components/Menu/DropdownMenu";
import { OverflowMenuButton } from "~/components/Menu/OverflowMenuButton";
import { toMenuItems, toMobileMenuItems } from "~/components/Menu/transformer";
import Switch from "~/components/Switch";
import { DailyReportDocumentSetting } from "~/components/DailyReportSettings";
import { actionToMenuItem, createRootMenuAction } from "~/actions";
import { changeHeadingPrefix } from "~/actions/definitions/documents";
import useActionContext, {
  ActionContextProvider,
} from "~/hooks/useActionContext";
import useCurrentUser from "~/hooks/useCurrentUser";
import { useDocumentActiveModels } from "~/hooks/useDocumentActiveModels";
import useMobile from "~/hooks/useMobile";
import usePolicy from "~/hooks/usePolicy";
import useRequest from "~/hooks/useRequest";
import useStores from "~/hooks/useStores";
import { MenuSeparator } from "~/components/primitives/components/Menu";
import { useDocumentMenuAction } from "~/hooks/useDocumentMenuAction";

type Props = (
  | { document: Document; documentId?: never }
  | { document?: never; documentId: string }
) & {
  /** Accessible label for a menu in a list or table. */
  ariaLabel?: string;
  /** Alignment w.r.t trigger - defaults to start */
  align?: "start" | "end";
  /** Trigger's variant - renders nude variant if unset */
  neutral?: boolean;
  /** Pass true if the document is currently being displayed */
  showDisplayOptions?: boolean;
  /** Whether to include the option of toggling embeds as menu item */
  showToggleEmbeds?: boolean;
  /** Invoked when the "Find and replace" menu item is clicked */
  onFindAndReplace?: () => void;
  /** Callback when a template is selected to apply its content to the document */
  onSelectTemplate?: (template: Template) => void;
  /** Invoked when the "Rename" menu item is clicked */
  onRename?: () => void;
  /** Invoked when menu is opened */
  onOpen?: () => void;
  /** Invoked when menu is closed */
  onClose?: () => void;
};

const loadingActions = createRootMenuAction([]);

function DocumentMenu({
  document: suppliedDocument,
  documentId,
  ariaLabel,
  align,
  neutral,
  showToggleEmbeds,
  showDisplayOptions,
  onSelectTemplate,
  onRename,
  onOpen,
  onClose,
  onFindAndReplace,
}: Props) {
  const { t } = useTranslation();
  const user = useCurrentUser();
  const isMobile = useMobile();
  const { documents, subscriptions, pins } = useStores();
  const id = suppliedDocument ? suppliedDocument.id : documentId;
  const { data, loading, error, request } = useRequest(() =>
    documents.fetch(id, { force: true })
  );
  const document = suppliedDocument ?? data;
  const waitingForDocument = !suppliedDocument && (!data || loading || !!error);
  const can = usePolicy(document);
  const activeModels = useDocumentActiveModels(document);

  const fetchAuxData = React.useCallback(async () => {
    if (!document) {
      return;
    }
    await Promise.all([
      subscriptions.fetchOne({
        documentId: document.id,
        event: SubscriptionType.Document,
      }),
      document.collectionId
        ? subscriptions.fetchOne({
            collectionId: document.collectionId,
            event: SubscriptionType.Document,
          })
        : noop,
      pins.fetchOne({
        documentId: document.id,
        collectionId: document.collectionId ?? null,
      }),
    ]);
  }, [document, pins, subscriptions]);
  const {
    loading: auxDataLoading,
    loaded: auxDataLoaded,
    request: auxDataRequest,
  } = useRequest(fetchAuxData);

  const handlePointerEnter = React.useCallback(() => {
    if (document && !auxDataLoading && !auxDataLoaded) {
      void auxDataRequest();
      void document.loadRelations();
    }
  }, [auxDataLoading, auxDataLoaded, auxDataRequest, document]);

  React.useEffect(() => {
    if (!suppliedDocument && document) {
      void auxDataRequest();
      void document.loadRelations();
    }
  }, [auxDataRequest, document, suppliedDocument]);

  const handleOpen = React.useCallback(() => {
    onOpen?.();
    if (!suppliedDocument) {
      void request();
    }
  }, [onOpen, request, suppliedDocument]);

  const handleEmbedsToggle = React.useCallback(
    (checked: boolean) => {
      if (checked) {
        document?.enableEmbeds();
      } else {
        document?.disableEmbeds();
      }
    },
    [document]
  );

  const handleFullWidthToggle = React.useCallback(
    (checked: boolean) => {
      if (!document) {
        return;
      }
      user.setPreference(UserPreference.FullWidthDocuments, checked);
      void user.save();
      document.fullWidth = checked;
      void document.save({ fullWidth: checked });
    },
    [user, document]
  );

  const handleInsightsToggle = React.useCallback(
    (checked: boolean) => {
      void document?.save({ insightsEnabled: checked });
    },
    [document]
  );

  const rootAction = useDocumentMenuAction({
    documentId: id,
    isViewing: showDisplayOptions,
    onFindAndReplace,
    onRename,
    onSelectTemplate,
  });

  const embedsDisabled = document?.embedsDisabled;
  const fullWidth = document?.fullWidth;
  const insightsEnabled = document?.insightsEnabled;
  const toggleSwitches = React.useMemo<React.ReactNode>(() => {
    if (!document || !can.update || !(showDisplayOptions || showToggleEmbeds)) {
      return;
    }

    return (
      <>
        <MenuSeparator />
        {showDisplayOptions && <HeadingPrefixMenuItem />}
        <DisplayOptions>
          {showDisplayOptions && (
            <Style>
              <DailyReportDocumentSetting document={document} />
            </Style>
          )}
          {can.updateInsights && (
            <Style>
              <ToggleMenuItem
                width={26}
                height={14}
                label={t("Enable viewer insights")}
                labelPosition="left"
                checked={!!insightsEnabled}
                onChange={handleInsightsToggle}
              />
            </Style>
          )}
          {showToggleEmbeds && (
            <Style>
              <ToggleMenuItem
                width={26}
                height={14}
                label={t("Enable embeds")}
                labelPosition="left"
                checked={!embedsDisabled}
                onChange={handleEmbedsToggle}
              />
            </Style>
          )}
          {showDisplayOptions && !isMobile && (
            <Style>
              <ToggleMenuItem
                width={26}
                height={14}
                label={t("Full width")}
                labelPosition="left"
                checked={!!fullWidth}
                onChange={handleFullWidthToggle}
              />
            </Style>
          )}
        </DisplayOptions>
      </>
    );
  }, [
    t,
    can.update,
    can.updateInsights,
    document,
    embedsDisabled,
    fullWidth,
    insightsEnabled,
    isMobile,
    showDisplayOptions,
    showToggleEmbeds,
    handleEmbedsToggle,
    handleFullWidthToggle,
    handleInsightsToggle,
  ]);

  const menuBody = waitingForDocument ? (
    <Style>
      {error && !loading ? (
        <span role="alert">
          {t("Something went wrong")}{" "}
          <button type="button" onClick={request}>
            {t("Click to retry")}
          </button>
        </span>
      ) : (
        <span role="status">{t("Loading")}</span>
      )}
    </Style>
  ) : (
    toggleSwitches
  );

  return (
    <ActionContextProvider value={{ activeModels }}>
      <DropdownMenu
        action={waitingForDocument ? loadingActions : rootAction}
        align={align}
        onOpen={handleOpen}
        onClose={onClose}
        ariaLabel={ariaLabel ?? t("Document options")}
        append={menuBody}
      >
        <OverflowMenuButton
          neutral={neutral}
          onPointerEnter={handlePointerEnter}
        />
      </DropdownMenu>
    </ActionContextProvider>
  );
}

/**
 * Renders the heading numbering submenu as part of the display options block.
 * A separate component so the action context is read inside the provider.
 */
const HeadingPrefixMenuItem = observer(function HeadingPrefixMenuItem_() {
  const context = useActionContext({ isMenu: true });
  const isMobile = useMobile();
  const item = actionToMenuItem(changeHeadingPrefix, context);

  // On mobile the display options are appended to a drawer rather than to menu
  // content, so there is no menu root for the submenu primitives to attach to.
  // Flatten the submenu into an inline group of options instead, which also
  // matches the toggles it sits alongside — picking one leaves the drawer open.
  if (isMobile) {
    if (item.type !== "submenu") {
      return null;
    }

    return (
      <>
        {toMobileMenuItems(
          [
            {
              type: "group",
              title: item.title,
              visible: item.visible,
              items: item.items,
            },
          ],
          noop,
          noop
        )}
      </>
    );
  }

  return <>{toMenuItems([item])}</>;
});

const ToggleMenuItem = styled(Switch)`
  * {
    font-weight: normal;
    color: ${s("textSecondary")};
  }
`;

const DisplayOptions = styled.div`
  padding: 8px 0 0;
`;

const Style = styled.div`
  padding: 12px;

  ${breakpoint("tablet")`
    padding: 4px 12px;
    font-size: 14px;
  `};
`;

export default observer(DocumentMenu);
