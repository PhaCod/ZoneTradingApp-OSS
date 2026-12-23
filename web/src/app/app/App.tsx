import { useNavigation } from '../../shared/navigation/navigation.ts';
import { RouteStage } from '../route-stage/RouteStage.tsx';

export function App() {
  const { path } = useNavigation();

  return <RouteStage path={path} />;
}
