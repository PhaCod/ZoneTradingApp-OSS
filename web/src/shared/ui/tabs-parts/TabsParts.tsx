import { Tabs as HeroTabs } from '@heroui/react';
import type { ComponentProps, ReactNode, ReactElement } from 'react';
import { Children, isValidElement } from 'react';
export function Root({
  value,
  defaultValue,
  onValueChange,
  children,
  className,
  orientation,
}: {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  children: ReactNode;
  className?: string;
  orientation?: 'horizontal' | 'vertical';
}) {
  return (
    <HeroTabs
      selectedKey={value}
      defaultSelectedKey={defaultValue}
      onSelectionChange={(key) => onValueChange?.(String(key))}
      className={className}
      orientation={orientation}
    >
      {children}
    </HeroTabs>
  );
}
export function List({ children, ...props }: ComponentProps<typeof HeroTabs.List>) {
  function collect(nodes: ReactNode): ReactElement[] {
    return Children.toArray(nodes).flatMap((node) => {
      if (!isValidElement<{ value?: string; children?: ReactNode }>(node)) {
        return [];
      }
      if (node.type === Trigger) {
        const { value, children, ...tabProps } = node.props;

        return [
          <HeroTabs.Tab
            {...tabProps}
            key={value}
            id={value}
          >
            {children}
          </HeroTabs.Tab>,
        ];
      }

      return collect(node.props.children);
    });
  }

  return <HeroTabs.List {...props}>{collect(children)}</HeroTabs.List>;
}
export function Trigger({
  value,
  title,
  ...props
}: Omit<ComponentProps<typeof HeroTabs.Tab>, 'id'> & { value: string; title?: string }) {
  return (
    <HeroTabs.Tab
      {...props}
      aria-description={title}
      id={value}
    />
  );
}
export function Content({
  value,
  ...props
}: Omit<ComponentProps<typeof HeroTabs.Panel>, 'id'> & { value: string }) {
  return (
    <HeroTabs.Panel
      {...props}
      id={value}
    />
  );
}
