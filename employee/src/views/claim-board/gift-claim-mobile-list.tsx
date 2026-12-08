import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Button, Listy, Spin, type ListyRef, type ListyScrollToConfig } from "antd";
import type { GiftClaimOrder } from "@sky-club/common";
import { GiftClaimMobileRow } from "../gift-claim-board";

export function GiftClaimMobileList({ orders, unread, onSelect, onWatch, position, hasMore, refreshing, loadingMore, error, onLoadMore }: {
  orders: GiftClaimOrder[];
  unread: Record<string, number>;
  onSelect: (id: string) => void;
  onWatch: (ids: string[]) => void;
  position: RefObject<ListyScrollToConfig>;
  hasMore: boolean;
  refreshing: boolean;
  loadingMore: boolean;
  error?: string;
  onLoadMore: () => void;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const list = useRef<ListyRef>(null);
  const scroller = useRef<HTMLElement>(null);
  const restored = useRef(false);
  const [height, setHeight] = useState(0);
  const canLoadMore = hasMore && !error && !refreshing && !loadingMore;

  useLayoutEffect(() => {
    const element = viewport.current!;
    const measure = () => setHeight(element.clientHeight);
    const watch = () => onWatch([...element.querySelectorAll<HTMLElement>("[data-mobile-claim-order]")]
      .slice(0, 100).map(row => row.dataset.mobileClaimOrder!));
    const resize = new ResizeObserver(measure);
    const mutations = new MutationObserver(watch);
    resize.observe(element);
    mutations.observe(element, { childList: true, subtree: true });
    measure();
    watch();
    return () => { resize.disconnect(); mutations.disconnect(); onWatch([]); };
  }, [onWatch]);

  useLayoutEffect(() => {
    if (!height || restored.current || !list.current) return;
    restored.current = true;
    list.current.scrollTo(position.current);
  }, [height, position]);

  useLayoutEffect(() => {
    if (!height || !canLoadMore) return;
    // A short batch can fit in the viewport without producing any scroll events.
    const frame = requestAnimationFrame(() => {
      const holder = viewport.current?.querySelector<HTMLElement>(".ant-listy-holder");
      if (holder && holder.scrollHeight <= holder.clientHeight + 1) onLoadMore();
    });
    return () => cancelAnimationFrame(frame);
  }, [height, orders.length, canLoadMore, onLoadMore]);

  function openOrder(id: string) {
    const element = scroller.current;
    if (element && element.scrollTop > 0) {
      const { top } = element.getBoundingClientRect();
      const first = [...element.querySelectorAll<HTMLElement>("[data-mobile-claim-order]")]
        .find(row => row.getBoundingClientRect().bottom > top);
      const atEnd = !hasMore && element.scrollHeight - element.scrollTop - element.clientHeight < 2;
      position.current = atEnd ? { key: orders.at(-1)!.id, align: "bottom" }
        : first ? { key: first.dataset.mobileClaimOrder!, align: "top", offset: first.getBoundingClientRect().top - top }
          : { key: id, align: "top" };
    } else {
      position.current = 0;
    }
    onSelect(id);
  }

  return <div className="gift-claim-mobile-feed">
    <div ref={viewport} className="gift-claim-mobile-viewport">
      {height > 0 ? <Listy ref={list} virtual height={height} items={orders} rowKey="id" rowHoverable={false}
        className="gift-live-mobile-list" classNames={{ item: "gift-claim-mobile-list-item" }}
        aria-label="已发布派单" role="list"
        itemRender={order => <GiftClaimMobileRow order={order} unread={unread[order.id]} onSelect={openOrder} />}
        onScroll={event => {
          scroller.current = event.currentTarget;
          const { scrollTop, scrollHeight, clientHeight } = event.currentTarget;
          if (canLoadMore && scrollHeight - scrollTop - clientHeight < 140) onLoadMore();
        }} /> : null}
    </div>
    {hasMore && (loadingMore || error) ? <div className="gift-claim-mobile-feed__footer">
      {error ? <span role="alert">{error}</span> : null}
      {loadingMore ? <Spin size="small" aria-label="加载更多派单" /> : <Button type="text" size="small" disabled={refreshing}
        onClick={onLoadMore}>重试加载</Button>}
    </div> : null}
  </div>;
}
