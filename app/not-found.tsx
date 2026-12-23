import { Frame } from "./frame";

export default function NotFound() {
  return (
    <Frame tab={null} here="" crest={null}>
      <h1 className="text-2xl font-black">That page is not here.</h1>
    </Frame>
  );
}
