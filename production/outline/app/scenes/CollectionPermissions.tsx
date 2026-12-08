import { observer } from "mobx-react";
import {
  CheckmarkIcon,
  CollectionIcon as AllCollectionsIcon,
  DisclosureIcon,
  SearchIcon,
  ShieldIcon,
} from "outline-icons";
import { useState } from "react";
import { Redirect } from "react-router-dom";
import styled from "styled-components";
import korean from "@shared/i18n/locales/ko_KR/translation.json";
import { s } from "@shared/styles";
import type { SharingCollection } from "@shared/types/sharingOverview";
import Button from "~/components/Button";
import Empty from "~/components/Empty";
import Heading from "~/components/Heading";
import CollectionIcon from "~/components/Icons/CollectionIcon";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "~/components/primitives/Popover";
import Scene from "~/components/Scene";
import useCurrentUser from "~/hooks/useCurrentUser";
import usePersistedState from "~/hooks/usePersistedState";
import useRequest from "~/hooks/useRequest";
import { client } from "~/utils/ApiClient";
import { homePath } from "~/utils/routeHelpers";
import { CollectionPermissionsOverview } from "./Home/SharingOverview";

const allCollectionsId = "all";
const allCollectionsLabel = "전체 컬렉션";

const fetchScope = () =>
  client.post<{ collections: SharingCollection[] }>(
    "/collections.sharingScope"
  );

/** A collection browser with workspace defaults and effective document permissions. */
export const CollectionPermissions = observer(function CollectionPermissions() {
  const user = useCurrentUser();
  const [selectedId, setSelectedId] = usePersistedState<string>(
    `permissions-collection-${user.id}`,
    ""
  );
  const { data, error, request } = useRequest(fetchScope, !user.isGuest);
  const options = data?.collections ?? [];
  const current =
    selectedId === allCollectionsId
      ? undefined
      : (options.find(({ id }) => id === selectedId) ?? options[0]);

  if (user.isGuest) {
    return <Redirect to={homePath()} />;
  }
  return (
    <Scene icon={<ShieldIcon />} title="권한 관리" wide>
      <Content lang="ko">
        <Heading>권한 관리</Heading>
        {error ? (
          <Empty>
            <span role="alert">{korean["Something went wrong"]}</span>{" "}
            <Button neutral onClick={request}>
              {korean["Click to retry"]}
            </Button>
          </Empty>
        ) : !data ? (
          <Empty>
            <span role="status">{korean["Loading"]}</span>
          </Empty>
        ) : (
          <CollectionPermissionsOverview
            collection={current}
            collections={options}
            refreshScope={request}
            collectionPicker={
              <CollectionPicker
                selected={current}
                options={options}
                onSelect={setSelectedId}
              />
            }
          />
        )}
      </Content>
    </Scene>
  );
});

export default CollectionPermissions;

function CollectionPicker({
  selected,
  options,
  onSelect,
}: {
  selected?: SharingCollection;
  options: SharingCollection[];
  onSelect: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const normalized = query.trim().normalize("NFKC").toLocaleLowerCase("ko-KR");
  const matches = options.filter(({ name }) =>
    name.normalize("NFKC").toLocaleLowerCase("ko-KR").includes(normalized)
  );
  const handleOpen = (value: boolean) => {
    setOpen(value);
    if (!value) {
      setQuery("");
    }
  };
  const handleSelect = (id: string) => {
    onSelect(id);
    handleOpen(false);
  };
  return (
    <Popover open={open} onOpenChange={handleOpen}>
      <PopoverTrigger>
        <PickerTrigger
          type="button"
          aria-label={`컬렉션 전환 · ${selected?.name ?? allCollectionsLabel}`}
        >
          {selected ? (
            <CollectionIcon collection={selected} size={19} />
          ) : (
            <AllCollectionsIcon size={19} aria-hidden />
          )}
          <span>{selected?.name ?? allCollectionsLabel}</span>
          <DisclosureIcon size={16} aria-hidden />
        </PickerTrigger>
      </PopoverTrigger>
      <PickerPopover align="start" width={335} aria-label="컬렉션 전환">
        <SearchField>
          <SearchIcon size={16} aria-hidden />
          <input
            type="search"
            placeholder="컬렉션 이름 검색"
            aria-label="컬렉션 이름 검색"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                !event.nativeEvent.isComposing &&
                matches.length === 1
              ) {
                event.preventDefault();
                handleSelect(matches[0].id);
              }
            }}
          />
        </SearchField>
        <PickerList aria-label="컬렉션 목록">
          <li>
            <PickerOption
              type="button"
              aria-current={!selected || undefined}
              onClick={() => handleSelect(allCollectionsId)}
            >
              <AllCollectionsIcon size={18} aria-hidden />
              <span>{allCollectionsLabel}</span>
              {!selected && <CheckmarkIcon size={15} aria-hidden />}
            </PickerOption>
          </li>
          {matches.map((collection) => (
            <li key={collection.id}>
              <PickerOption
                type="button"
                aria-current={collection.id === selected?.id || undefined}
                onClick={() => handleSelect(collection.id)}
              >
                <CollectionIcon collection={collection} size={18} />
                <span>{collection.name}</span>
                {collection.id === selected?.id && (
                  <CheckmarkIcon size={15} aria-hidden />
                )}
              </PickerOption>
            </li>
          ))}
        </PickerList>
        {!matches.length && (
          <SearchEmpty role="status">일치하는 컬렉션이 없습니다.</SearchEmpty>
        )}
      </PickerPopover>
    </Popover>
  );
}

const Content = styled.div`
  max-width: 940px;
  margin: 0 auto;
`;

const PickerTrigger = styled.button`
  display: inline-flex;
  min-width: 0;
  max-width: 100%;
  align-items: center;
  gap: 6px;
  min-height: 34px;
  margin-inline-start: -5px;
  padding: 3px 5px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: ${s("text")};
  text-align: start;
  font: inherit;
  font-weight: 650;
  cursor: var(--pointer);

  span {
    overflow-wrap: anywhere;
  }
  svg {
    flex-shrink: 0;
  }
  svg:last-child {
    color: ${s("textSecondary")};
  }
  &:hover,
  &[aria-expanded="true"] {
    background: ${s("sidebarBackground")};
  }
`;

const PickerPopover = styled(PopoverContent)`
  max-width: calc(100vw - 20px);
  padding: 8px;
`;

const SearchField = styled.label`
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 34px;
  padding: 0 8px;
  margin-bottom: 6px;
  border: 1px solid ${s("divider")};
  border-radius: 5px;
  font-size: 13px;
  color: ${s("textSecondary")};

  svg {
    flex-shrink: 0;
  }
  input {
    width: 100%;
    min-width: 0;
    border: 0;
    background: transparent;
    color: ${s("text")};
    font: inherit;
  }
`;

const PickerList = styled.ul`
  max-height: 260px;
  overflow-y: auto;
  list-style: none;
  padding: 0;
  margin: 0;
`;

const PickerOption = styled.button`
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  min-height: 34px;
  padding: 5px 7px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: ${s("text")};
  font: inherit;
  font-size: 13px;
  text-align: start;
  cursor: var(--pointer);

  span {
    flex: 1;
    overflow-wrap: anywhere;
  }
  svg {
    flex-shrink: 0;
  }
  &[aria-current="true"] {
    font-weight: 600;
  }
  &:hover,
  &[aria-current="true"] {
    background: ${s("sidebarBackground")};
  }
`;

const SearchEmpty = styled.div`
  padding: 10px 7px;
  font-size: 13px;
  color: ${s("textSecondary")};
`;
