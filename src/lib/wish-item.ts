export type ReservationState = "available" | "partial" | "reserved" | "purchased";
export type ImageCrop = { x: number; y: number; width: number; height: number };

export type WishItem = {
  id: string;
  title: string;
  brand?: string | null;
  description?: string | null;
  category: string;
  priceRub?: number | null;
  priceExact?: number | null;
  roundedPriceRub?: number | null;
  priceCheckedAt?: number | null;
  updatedAt?: number | null;
  priceNote?: string | null;
  imageUrl?: string | null;
  imageRef?: string | null;
  imageStyle?: "cutout" | "organic" | "masked";
  imageZoom?: number;
  imagePosition?: string;
  imageCrop?: ImageCrop | null;
  sourceUrl: string;
  size?: string | null;
  color?: string | null;
  variant?: string | null;
  desiredQuantity?: number | null;
  quantity?: number | null;
  priority?: number | null;
  allowAlternatives?: boolean | null;
  reservationState?: ReservationState;
  isMine?: boolean;
  /** A confirmed local write is waiting for exact catalogue aggregates. */
  availabilityPending?: boolean;
  availability?: {
    desired: number;
    reserved: number;
    purchased: number;
    remaining: number;
    state: ReservationState;
    isMine: boolean;
    mineStatus?: "reserved" | "purchased" | null;
  };
};
