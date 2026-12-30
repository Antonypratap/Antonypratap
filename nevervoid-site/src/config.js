// Business facts used across the site. Everything here was taken from the
// live nevervoid.com pages; anything not found there is left null rather than
// guessed.
// Editable business details live in content/business.json (the website
// editor's "Business details" form). The rest is fixed here.
import fs from 'node:fs';
export const BUSINESS = JSON.parse(fs.readFileSync(new URL('../content/business.json', import.meta.url), 'utf8'));
const B = BUSINESS;
export const SITE = {
  name: 'Nevervoid Photography',
  shortName: 'Nevervoid',
  origin: 'https://www.nevervoid.com',
  founder: 'Antony Pratap',
  foundingYear: 2008,
  email: B.email,
  // One number for calls and WhatsApp everywhere (owner, 2 Nov 2026).
  phone: String(B.phone).replace(/\D/g, ''),
  phoneDisplay: B.phoneDisplay,
  locality: 'Bengaluru',
  localityAlt: 'Bangalore',
  region: 'Karnataka',
  country: 'IN',
  // Keep this identical to the Google Business Profile (name, address, phone).
  studioName: B.studioName,
  streetAddress: B.streetAddress,
  postalCode: String(B.postalCode),
  googleBusiness: B.googleBusiness,
  social: B.social.map((x) => [x.name, x.url]),
  sameAs: B.sameAs,
  // Set by the build from data/media.json (the Nevervoid logo image, i-LPQ9Jzq).
  defaultOgImage: null,
};

export const fullAddress = () => `${SITE.streetAddress}, ${SITE.locality}, ${SITE.region} ${SITE.postalCode}`;
export const mapsLink = () => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${SITE.studioName}, ${fullAddress()}`)}`;
export const waLink = (topic, number = SITE.phone) =>
  `https://wa.me/${number}?text=${encodeURIComponent(`Hi, I’m interested in ${topic} in Bangalore`)}`;

// Family portraits in the studio are quoted on WhatsApp: the visitor tells us
// how many people are coming and we reply with the price (owner, Dec 2026).
export const familyWaLink = (number = SITE.phone) =>
  `https://wa.me/${number}?text=${encodeURIComponent('Hi, I’d like a family portrait session at your Banaswadi studio. We are __ people (adults: __, children: __). Could you share the pricing?')}`;

// Online booking (Cal.com), owner, 3 Nov 2026.
export const BOOKING = B.booking;
