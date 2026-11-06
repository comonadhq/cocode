// The production icon, as GitHub shows the CoCode app, whatever this build's channel.
import appIconUrl from "../../../../assets/prod/cocode-black-web-apple-touch-180.png";

export function CoCodeAppIcon(props: { readonly className?: string }) {
  return <img src={appIconUrl} alt="" className={props.className} />;
}
