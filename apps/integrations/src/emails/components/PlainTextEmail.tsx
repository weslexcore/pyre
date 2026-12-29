import { Body, Html } from '@react-email/components';

/** A plain text email as an inbox shows it: for previews only, it is sent as text alone. */
export function PlainTextEmail({ text }: { text: string }) {
  return (
    <Html lang="en">
      <Body style={{ backgroundColor: '#ffffff', margin: 0, padding: '24px' }}>
        <div
          style={{
            color: '#222222',
            fontFamily: 'Arial, Helvetica, sans-serif',
            fontSize: '14px',
            lineHeight: '21px',
            whiteSpace: 'pre-wrap',
          }}
        >
          {text}
        </div>
      </Body>
    </Html>
  );
}
